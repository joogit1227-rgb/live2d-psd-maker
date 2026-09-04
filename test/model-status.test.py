#!/usr/bin/env python3
"""model_status.build_status の単体テスト（合成キャッシュ辞書で検証）。

scan_cache_dir 相当のキャッシュを辞書で渡して、
- refs に main が無い（コミットハッシュ直指定DL直後）でも、
  snapshot に期待コミットが実在すれば ok: true になること
- 不一致（未取得・別コミット）なら ok: false のままであること
を検証する。

実行: python test/model-status.test.py
（npm test からは test/models-status.test.mjs 経由で呼ばれる）
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from model_status import build_status  # noqa: E402

MODELS = [
    {
        "id": "layerdiff3d",
        "name": "LayerDiff3D",
        "repoId": "layerdifforg/seethroughv0.0.2_layerdiff3d",
        "revision": "966721bb4ef2ddc3af3696862fa10b3f78d9785d",
    }
]
EXPECTED = MODELS[0]["revision"]
REPO_ID = MODELS[0]["repoId"]


def row_for(entry: dict | None) -> dict:
    cache = {REPO_ID: entry} if entry is not None else {}
    return build_status(MODELS, cache)[0]


def main() -> None:
    def check(cond: bool, message: str) -> None:
        if not cond:
            raise AssertionError(message)

    # 1) refs/main が無い（コミットハッシュ直指定DL直後のキャッシュ）でも、
    #    snapshots/ に期待コミットが実在すれば ok
    row = row_for(
        {"present": True, "revision": None, "refs": {}, "commits": {EXPECTED}, "sizeOnDisk": 100}
    )
    check(row["present"] is True and row["ok"] is True, f"refs無し+一致は ok のはず: {row}")

    # 2) refs/main が別コミットでも、期待コミットの snapshot があれば ok
    row = row_for(
        {
            "present": True,
            "revision": "0" * 40,
            "refs": {"main": "0" * 40},
            "commits": {EXPECTED},
            "sizeOnDisk": 100,
        }
    )
    check(row["ok"] is True, f"別mainでも期待snapshotがあれば ok のはず: {row}")

    # 3) refs/main 一致（推論経由DLなど従来経路）は引き続き ok
    row = row_for(
        {
            "present": True,
            "revision": EXPECTED,
            "refs": {"main": EXPECTED},
            "commits": {EXPECTED},
            "sizeOnDisk": 100,
        }
    )
    check(row["ok"] is True, f"従来経路（refs/main一致）も ok のはず: {row}")

    # 4) snapshot に期待コミットが無ければ ok にならない（未取得・別コミット）
    row = row_for(
        {"present": True, "revision": None, "refs": {}, "commits": {"0" * 40}, "sizeOnDisk": 100}
    )
    check(row["ok"] is False and row["present"] is True, f"不一致は ok:false のはず: {row}")

    # 5) キャッシュに repo が無い場合は present:false / ok:false
    row = row_for(None)
    check(row["ok"] is False and row["present"] is False, f"未取得は ok:false のはず: {row}")

    # 6) 旧形式（commits キーが無い）でも refs/main 一致なら ok
    row = row_for({"present": True, "revision": EXPECTED, "refs": {"main": EXPECTED}, "sizeOnDisk": 100})
    check(row["ok"] is True, f"旧形式キャッシュも refs/main 一致なら ok のはず: {row}")

    print("model-status unit test: ok")


if __name__ == "__main__":
    main()
