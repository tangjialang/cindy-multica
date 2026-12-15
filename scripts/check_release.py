"""Check the Multica Bridge package and shareable docs without printing matched data."""

import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "plugin"
PAYLOAD = {
    "agent-dispatch.js", "manual/dispatch/MANUAL.md",
    "board/discussion.js", "board/relations.js",
    "INTRO.en.md", "INTRO.zh-CN.md", "node/reader.cjs", "board/reader.css", "board/reader.js",
    "board/vendor/marked.js", "board/vendor/marked.LICENSE.txt",
    "board/vendor/purify.js", "board/vendor/purify.LICENSE.txt",
    "board-icon.png", "node/cli-install.cjs", "node/cli-login.cjs", "board/setup.js",
    "ghost.json", "main.js", "node/worker.cjs", "node/catalog.cjs",
    "node/comment-content.cjs", "node/desktop-tools.cjs", "node/dispatch.cjs",
    "node/issue-comments.cjs", "node/issue-editor.cjs", "node/multica.cjs",
    "node/dashboard.cjs", "node/board-cache.cjs", "node/cindy-groups.cjs", "board/index.html", "board/board.css", "board/model.js",
    "board/bridge.js", "board/board.js",
    "claim-service.js", "isolated-task.js", "board/issue-actions.js", "node/issue-links.cjs",
    "group-relay.js", "group-delivery.js", "group-store.js", "board/group-ui.js", "board/target-picker.js",
}
PATTERNS = {
    "embedded UUID": r"(?i)\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b",
    "teammate ID": r"\bbot_\d+_[\w-]+",
    "personal path": r"(?i)(?:[a-z]:[/\\]+users[/\\]+|/(?:Users|home)/)[^/\\\s]+",
    "email address": r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+",
    "device or session link": r"(?i)cindy://(?:session/|[^\s]*[?&]device=)",
    "private key": r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----",
    "credential": r"\b(?:(?:mul_|mat_|gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)",
}


def scan(name, text):
    for label, pattern in PATTERNS.items():
        if re.search(pattern, text):
            raise ValueError(f"{name}: {label}")


def main():
    manifest = json.loads((SOURCE / "ghost.json").read_text(encoding="utf-8"))
    if manifest.get("version") != "0.16.2" or f"Cindy-Multica-Bridge/{manifest['version']}" not in (SOURCE / "main.js").read_text(encoding="utf-8"):
        raise ValueError("Unexpected release version or User-Agent")
    if manifest.get("readme") != {"en": "INTRO.en.md", "zh-CN": "INTRO.zh-CN.md"} or manifest.get("icon") != "board-icon.png":
        raise ValueError("Unexpected introduction or icon")
    package = SOURCE / f"{manifest['id']}-{manifest['version']}.cindy"
    with ZipFile(package) as archive:
        entries = archive.infolist()
        if archive.comment or len(entries) != len(PAYLOAD) or set(archive.namelist()) != PAYLOAD:
            raise ValueError("Unexpected archive contents or metadata")
        for entry in entries:
            data = archive.read(entry)
            if entry.comment or data != (SOURCE / entry.filename).read_bytes():
                raise ValueError(f"{entry.filename}: unexpected metadata or source mismatch")
            if entry.filename == "board-icon.png":
                import hashlib
                if hashlib.sha256(data).hexdigest() != "0bfff62c39fe2edb6f8e15b35131c883519f95fc7bece758b9f891e25b88e406":
                    raise ValueError("Unexpected board icon")
            else:
                scan(entry.filename, data.decode("utf-8"))
    if manifest["id"] != "multica-bridge":
        raise ValueError("Unexpected plugin ID")
    for file in PAYLOAD - {"board-icon.png"}:
        source = (SOURCE / file).read_text(encoding="utf-8")
        if "dispatch_workspace_id" in source or "派发工作区" in source:
            raise ValueError(f"{file}: legacy workspace setting found")
    for name in ("README.md", "CLI-COVERAGE.md"):
        scan(name, (ROOT / name).read_text(encoding="utf-8"))
    print(f"PASS: {package.name}; {len(PAYLOAD)} payload files match source; docs checked; no legacy workspace setting")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, OSError) as error:
        sys.exit(str(error))
