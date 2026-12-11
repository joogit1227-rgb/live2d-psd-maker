#!/usr/bin/env python3
"""Return local DWPose landmarks in the uploaded artwork's pixel coordinates."""

import io
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

from pose_split import BODY_NAMES, IMG_W, detect_joints

MAX_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 4096 * 4096
# COCO-WholeBody indexes for the hand root, finger bases, and toe tips.
EDITOR_KEYPOINTS = {
    **dict(enumerate(BODY_NAMES)),
    17: "l_big_toe", 18: "l_small_toe", 20: "r_big_toe", 21: "r_small_toe",
    91: "l_hand_root", 112: "r_hand_root",
    96: "l_palm_index", 100: "l_palm_middle", 104: "l_palm_ring",
    117: "r_palm_index", 121: "r_palm_middle", 125: "r_palm_ring",
}


def subject_mask(image):
    rgba = np.asarray(image)
    alpha = rgba[:, :, 3]
    if np.count_nonzero(alpha < 24) > alpha.size * 0.05:
        return alpha >= 32
    rgb = rgba[:, :, :3].astype(np.int16)
    border = np.concatenate((rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]))
    background = np.median(border, axis=0)
    # Only use the silhouette when the image has a uniform border.
    uniform = np.mean(np.max(np.abs(border - background), axis=1) <= 12) >= 0.95
    return np.max(np.abs(rgb - background), axis=2) > 24 if uniform else None


def frame_for_pose(image, visible):
    width, height = image.size
    if visible is not None:
        if np.count_nonzero(visible) < 20:
            raise ValueError("No visible subject")
        rows, cols = np.flatnonzero(visible.any(axis=1)), np.flatnonzero(visible.any(axis=0))
        left, right = int(cols[0]), int(cols[-1]) + 1
        top, bottom = int(rows[0]), int(rows[-1]) + 1
    else:
        left, top, right, bottom = 0, 0, width, height
    subject = image.crop((left, top, right, bottom))
    # Fill the model's 3:4 view, with a small border around the subject.
    frame_width, frame_height = 960, 1280
    scale = min(frame_width / subject.width, frame_height / subject.height) * 0.94
    resized = subject.resize((max(1, round(subject.width * scale)), max(1, round(subject.height * scale))),
                             Image.Resampling.LANCZOS)
    frame = Image.new("RGB", (frame_width, frame_height), (114, 114, 114))
    pad_x, pad_y = (frame_width - resized.width) // 2, (frame_height - resized.height) // 2
    frame.paste(resized, (pad_x, pad_y), resized.getchannel("A"))
    bgr = cv2.cvtColor(np.asarray(frame), cv2.COLOR_RGB2BGR)
    return bgr, (left, top), (pad_x, pad_y), (resized.width / subject.width, resized.height / subject.height)


def paired_prediction(frame, session):
    joints = detect_joints(frame, session, EDITOR_KEYPOINTS)
    mirrored = detect_joints(cv2.flip(frame, 1), session, EDITOR_KEYPOINTS)
    width_factor = frame.shape[1] / IMG_W
    output = {}
    for name, (x, y, confidence) in joints.items():
        other_name = {"r_": "l_", "l_": "r_"}.get(name[:2])
        fx, fy, flipped_confidence = mirrored.get(other_name + name[2:] if other_name else name,
                                                   (IMG_W - x, y, confidence))
        fx = IMG_W - fx
        # Averaging a horizontally reflected pass reduces left/right bias.
        x, y = (x + fx) / 2, (y + fy) / 2
        output[name] = {
            "x": x * width_factor,
            "y": y * width_factor,
            "confidence": (confidence + flipped_confidence) / 2,
        }
    return output


def refine_from_close_view(frame, session, predicted):
    height, width = frame.shape[:2]
    # This tighter view stays inside the original crop's 3% border allowance.
    factor = 1.03
    center = (width / 2, height / 2)
    matrix = cv2.getRotationMatrix2D(center, 0, factor)
    zoomed = cv2.warpAffine(frame, matrix, (width, height), borderValue=(114, 114, 114))
    detailed = paired_prediction(zoomed, session)
    for side in ("r_", "l_"):
        wrist_candidate = detailed[side + "wrist"]
        predicted[side + "close_wrist"] = {
            "x": center[0] + (wrist_candidate["x"] - center[0]) / factor,
            "y": center[1] + (wrist_candidate["y"] - center[1]) / factor,
            "confidence": wrist_candidate["confidence"],
        }
        key = side + "elbow"
        original, candidate = predicted[key], detailed[key]
        if candidate["confidence"] < max(0.4, original["confidence"] - 0.08):
            continue
        x = center[0] + (candidate["x"] - center[0]) / factor
        y = center[1] + (candidate["y"] - center[1]) / factor
        # A substantially different answer is ambiguous; retain the full view.
        shoulder, wrist = predicted[side + "shoulder"], predicted[side + "wrist"]
        arm_span = np.hypot(wrist["x"] - shoulder["x"], wrist["y"] - shoulder["y"])
        if np.hypot(x - original["x"], y - original["y"]) <= arm_span * 0.06:
            original.update(x=x, y=y)


def refine_knee(visible, hip, knee, ankle):
    span = ankle["y"] - hip["y"]
    if span < 20:
        return
    x, y = knee["x"], knee["y"]
    max_shift = span * 0.035
    drift = (ankle["x"] - hip["x"]) / span
    height, width = visible.shape

    def section(row):
        seed = round(x + (row - y) * drift)
        if not (0 <= row < height and 0 <= seed < width and visible[row, seed]):
            return None
        line = visible[row]
        before, after = np.flatnonzero(~line[:seed]), np.flatnonzero(~line[seed:])
        if not len(before) or not len(after):
            return None
        left, right = before[-1] + 1, seed + after[0] - 1
        size = right - left + 1
        if not span * 0.07 <= size <= span * 0.27:
            return None
        return (left + right) / 2, size

    # Locate the start of the narrow bend band near the detected knee, while
    # smoothing edge details such as stocking trims and individual pixels.
    rows = sorted({round(y + max_shift * step) for step in np.linspace(-1.5, 1.25, 12)})
    samples = [(row, section(row)) for row in rows]
    if any(sample is None for _, sample in samples) or len(samples) < 5:
        return
    sizes = [sample[1] for _, sample in samples]
    smooth = [float(np.median(sizes[i - 1:i + 2])) for i in range(1, len(sizes) - 1)]
    narrow = min(smooth)
    tolerance = max(2, narrow * 0.04)
    fitted_y = y
    if smooth[0] > narrow + tolerance:
        first = next(i for i, size in enumerate(smooth) if size <= narrow + tolerance)
        bend_y = rows[first + 1]
        if y - max_shift <= bend_y < y:
            # A bend at the search limit is less certain than one near its centre.
            fitted_y = (y + bend_y) / 2 if y - bend_y > max_shift * 0.8 else bend_y
    center = section(round(fitted_y))
    if center and abs(center[0] - x) <= span * 0.025:
        knee.update(x=center[0], y=fitted_y)


def landmarks(image, model_path):
    visible = subject_mask(image)
    frame, origin, pad, scale = frame_for_pose(image, visible)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(model_path), sess_options=options, providers=["CPUExecutionProvider"])
    joints = paired_prediction(frame, session)
    refine_from_close_view(frame, session, joints)
    for point in joints.values():
        for axis, name in enumerate(("x", "y")):
            point[name] = origin[axis] + (point[name] - pad[axis]) / scale[axis]
    if visible is not None:
        for side in ("r_", "l_"):
            refine_knee(visible, joints[side + "hip"], joints[side + "knee"], joints[side + "ankle"])
    bottom_clipped = visible is not None and all(
        np.count_nonzero(row) >= max(4, image.width * 0.025) for row in visible[-2:]
    )
    return {"width": image.width, "height": image.height, "joints": joints, "bottomClipped": bottom_clipped}


def main():
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Invalid image size")
    with Image.open(io.BytesIO(data)) as source:
        if source.format not in {"PNG", "WEBP"} or source.width * source.height > MAX_PIXELS:
            raise ValueError("Unsupported image format or dimensions")
        image = source.convert("RGBA")
    model_path = Path(__file__).resolve().parents[1] / ".still2rig-psd/models/dw-ll_ucoco_384.onnx"
    print(json.dumps(landmarks(image, model_path), allow_nan=False))


if __name__ == "__main__":
    main()
