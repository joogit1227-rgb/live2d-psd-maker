#!/usr/bin/env python3
"""See-through モデル（LayerDiff3D / Marigold）の状態確認とダウンロード。

see-venv の python で実行する（huggingface_hub を使用）。
  --mode status   : 各モデルがダウンロード済みか・リビジョンが期待値と一致するかを JSON で出力
  --mode download : 未取得モデルを snapshot_download で取得し（不足分のみ）、status を出力
  --jsonl         : download 時に進捗イベントを JSON Lines で出力（デスクトップアプリ用）
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def load_model_defs(config: Path) -> list[dict]:
    """configs/models.json からモデル定義（repoId / revision）を読み込む。"""
    data = json.loads(config.read_text(encoding="utf-8"))
    return data["models"]


def _resolve_commit(value) -> str | None:
    """repo.refs の値（CachedRevisionInfo または文字列）から commit hash を取り出す。"""
    if isinstance(value, str):
        return value
    return getattr(value, "commit_hash", None)


def collect_cache() -> dict[str, dict]:
    """HF キャッシュをスキャンし、repo_id ごとにリビジョンとサイズを集める。"""
    from huggingface_hub import scan_cache_dir

    info = scan_cache_dir()
    cache: dict[str, dict] = {}
    for repo in info.repos:
        refs = {name: _resolve_commit(commit) for name, commit in repo.refs.items()}
        # snapshots/ に実在するコミット一覧。refs は「ブランチ名（main 等）でのDL」時にしか
        # 書かれないため、コミットハッシュ直指定DL（models download）の判定に使う。
        commits = {revision.commit_hash for revision in repo.revisions}
        cache[repo.repo_id] = {
            "present": True,
            "revision": refs.get("main"),
            "refs": refs,
            "commits": commits,
            "sizeOnDisk": repo.size_on_disk,
        }
    return cache


def build_status(models: list[dict], cache: dict[str, dict]) -> list[dict]:
    """モデルごとに、有無・リビジョン一致・サイズをまとめる。"""
    rows = []
    for model in models:
        cached = cache.get(model["repoId"]) or {}
        revision = cached.get("revision")
        expected = model.get("revision")
        # 期待コミットの snapshot が実在すれば ok。
        # refs/main が無い（コミットハッシュ直指定DL直後）でも正しく判定できる。
        commits = set(cached.get("commits") or [])
        has_expected_snapshot = bool(commits) and expected in commits
        rows.append(
            {
                "id": model["id"],
                "name": model["name"],
                "repoId": model["repoId"],
                "present": bool(cached),
                "revision": revision,
                "expectedRevision": expected,
                "ok": bool(cached) and (revision == expected or has_expected_snapshot),
                "bytes": cached.get("sizeOnDisk"),
            }
        )
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="configs/models.json のパス")
    parser.add_argument("--mode", choices=["status", "download"], default="status")
    parser.add_argument("--jsonl", action="store_true", help="download 時に進捗を JSON Lines で出力")
    args = parser.parse_args()

    models = load_model_defs(args.config)

    if args.mode == "status":
        rows = build_status(models, collect_cache())
        print(json.dumps({"ok": all(row["ok"] for row in rows), "models": rows}))
        return

    # download モード: 期待リビジョンを指定して取得（不足分のみダウンロードされる）。
    from huggingface_hub import snapshot_download

    def emit(event: dict) -> None:
        if args.jsonl:
            print(json.dumps(event), flush=True)

    emit({"type": "stage", "stage": "model_download"})
    for model in models:
        emit(
            {
                "type": "model",
                "model": model["id"],
                "name": model["name"],
                "revision": model.get("revision"),
            }
        )
        snapshot_download(repo_id=model["repoId"], revision=model.get("revision"))

    rows = build_status(models, collect_cache())
    result = {"ok": all(row["ok"] for row in rows), "models": rows}
    # --jsonl 時はイベントのみを stdout へ出し、通常 JSON を混ぜない（通信契約の分離）。
    if args.jsonl:
        emit({"type": "result", **result})
    else:
        print(json.dumps(result))


if __name__ == "__main__":
    main()
