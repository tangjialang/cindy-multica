"""Check the Multica Bridge package and shareable docs without printing matched data."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
from zipfile import BadZipFile, ZipFile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "plugin"
PAYLOAD = {
    "board/reference.js", "ui/reference.html", "node/reference.cjs",
    "agent-dispatch.js", "manual/dispatch/MANUAL.md",
    "board/discussion.js", "board/relations.js",
    "INTRO.en.md", "INTRO.zh-CN.md", "node/reader.cjs", "board/reader.css", "board/reader.js",
    "board/vendor/marked.js", "board/vendor/marked.LICENSE.txt",
    "board/vendor/purify.js", "board/vendor/purify.LICENSE.txt",
    "board-icon.png", "node/cli-install.cjs", "node/cli-login.cjs", "board/setup.js",
    "ghost.json", "main.js", "node/worker.cjs", "node/catalog.cjs",
    "node/confirmed-writeback.cjs", "node/agent-relay.cjs", "node/relation-tools.cjs", "node/multica-mcp.cjs", "board/writeback.js", "board/agent-relay.js",
    "node/comment-content.cjs", "node/desktop-tools.cjs", "node/dispatch.cjs",
    "node/issue-comments.cjs", "node/issue-editor.cjs", "node/multica.cjs",
    "node/dashboard.cjs", "node/board-cache.cjs", "board/index.html", "board/board.css", "board/model.js",
    "board/bridge.js", "board/board.js",
    "ownership.js", "claim-service.js", "isolated-task.js", "board/issue-actions.js", "node/issue-links.cjs",
    "board/target-picker.js",
}
FORGE_GENERATED = {'icon.png'}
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


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r'(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}', value):
        raise ValueError('Expected a stable numeric version X.Y.Z')
    return tuple(map(int, value.split('.')))


def market_check(candidate, current, occupied, pending):
    if pending and pending != 'none':
        version(pending)
        raise ValueError('A submission is already pending')
    if not current or not occupied or not pending:
        raise ValueError('Unknown market state: verify current, occupied and pending versions')
    taken = [version(current)] + [version(v) for v in occupied.split(',')]
    if version(candidate) <= max(taken):
        raise ValueError('Version must exceed the current and all occupied versions')


def check_source(manifest):
    if manifest.get('id') != 'multica-bridge':
        raise ValueError('Unexpected plugin ID')
    candidate = manifest.get('version')
    version(candidate)
    notes = manifest.get('releaseNotes')
    if not isinstance(notes, str) or not notes.strip() or not re.search(r'[一-龥]', notes) or re.search(r'<[^>]+>|\*\*|^# ', notes, re.M):
        raise ValueError('Expected Chinese plain-text releaseNotes')
    agent = re.findall(r'Cindy-Multica-Bridge/([^\s\x27"]+)', (SOURCE / 'main.js').read_text(encoding='utf-8'))
    if agent != [candidate] or f'当前开发版为 {candidate}。' not in (ROOT / 'README.md').read_text(encoding='utf-8'):
        raise ValueError('Version mismatch: main.js User-Agent or README.md')
    if manifest.get('readme') != {'en':'INTRO.en.md','zh-CN':'INTRO.zh-CN.md'} or manifest.get('icon') != 'board-icon.png':
        raise ValueError('Unexpected introduction or icon')
    for name in sorted(PAYLOAD):
        path = SOURCE / name
        if path.is_symlink() or SOURCE.resolve() not in path.resolve().parents:
            raise ValueError('Unexpected source link')
        data = path.read_bytes()
        if name == 'board-icon.png':
            if hashlib.sha256(data).hexdigest() != '0bfff62c39fe2edb6f8e15b35131c883519f95fc7bece758b9f891e25b88e406':
                raise ValueError('Unexpected board icon')
            continue
        text = data.decode('utf-8')
        scan(name, text)
        if 'dispatch_workspace_id' in text or '派发工作区' in text:
            raise ValueError('Legacy dispatch setting found')
    for name in ('README.md', 'CLI-COVERAGE.md', 'READER.md', 'DISPATCH_RECOVERY.md', 'ROADMAP.md'):
        scan(name, (ROOT / name).read_text(encoding='utf-8'))


def main():
    parser = argparse.ArgumentParser(description='Offline checks only. Never publishes.')
    parser.add_argument('--source-only', action='store_true')
    parser.add_argument('--package', type=Path)
    parser.add_argument('--release', action='store_true')
    parser.add_argument('--current')
    parser.add_argument('--occupied', help='Comma-separated occupied versions, including current')
    parser.add_argument('--pending', help='Pending version, or none when verified')
    args = parser.parse_args()
    if args.source_only and (args.release or args.package) or (not args.release and any((args.current,args.occupied,args.pending))):
        parser.error('Market facts require --release and a package')
    manifest = json.loads((SOURCE / "ghost.json").read_text(encoding="utf-8"))
    check_source(manifest)
    if args.source_only:
        print(f"PASS source {manifest['version']} ({len(PAYLOAD)} files), market not checked")
        return
    package = args.package or SOURCE / f"{manifest['id']}-{manifest['version']}.cindy"
    with ZipFile(package) as archive:
        entries = archive.infolist()
        names = set(archive.namelist())
        if archive.comment or names not in (PAYLOAD, PAYLOAD | FORGE_GENERATED):
            raise ValueError("Unexpected archive contents or metadata")
        for entry in entries:
            if entry.filename in FORGE_GENERATED:
                if entry.comment or entry.file_size < 8 or archive.read(entry)[:8] != b'\x89PNG\r\n\x1a\n':
                    raise ValueError(f"{entry.filename}: invalid Forge-generated icon")
                continue
            source = (SOURCE / entry.filename).read_bytes()
            if entry.comment or entry.file_size != len(source) or archive.read(entry) != source:
                raise ValueError(f"{entry.filename}: unexpected metadata or source mismatch")
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    if args.release:
        market_check(manifest['version'], args.current, args.occupied, args.pending)
    mode = 'supplied market facts checked, host preflight required' if args.release else 'market not checked'
    print(f"PASS {manifest['version']} {len(PAYLOAD)} files SHA256={digest} {mode}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, BadZipFile):
        sys.exit('FAIL: missing or invalid package or source file')
    except (KeyError, ValueError) as error:
        sys.exit(str(error))
