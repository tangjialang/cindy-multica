"""Offline release checks with synthetic market facts and temporary archives."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import check_release as release


class ReleaseChecks(unittest.TestCase):
    def test_fresh_version_and_numeric_order(self):
        release.market_check('0.16.3', '0.16.2', '0.16.1,0.16.2', 'none')
        release.market_check('0.16.11', '0.16.10', '0.16.10', 'none')

    def test_existing_older_pending_and_unknown(self):
        for candidate, current, used, pending in [
            ('0.16.2', '0.16.2', '0.16.2', 'none'),
            ('0.16.1', '0.16.2', '0.16.2', 'none'),
            ('0.16.3', '0.16.2', '0.16.2,0.16.3', 'none'),
            ('0.16.4', '0.16.2', '0.16.2', '0.16.3'),
            ('0.16.3', '0.16.2', None, None),
            ('0.16.3', None, '0.16.2', 'none'),
            ('0.16.03', '0.16.2', '0.16.2', 'none'),
        ]:
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                release.market_check(candidate, current, used, pending)

    def test_notes_and_version_alignment(self):
        manifest = json.loads((release.SOURCE / 'ghost.json').read_text(encoding='utf-8'))
        for change in [{'releaseNotes':'  '}, {'releaseNotes':'**模拟**'}, {'version':'0.0.0'}]:
            with self.assertRaises(ValueError):
                release.check_source({**manifest, **change})

    def test_full_archive_and_exclusions(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / 'fixture.cindy'
            for case in ['clean', 'changed', 'extra']:
                with ZipFile(package, 'w') as out:
                    for name in release.PAYLOAD:
                        data = (release.SOURCE / name).read_bytes()
                        out.writestr(name, data + (b' ' if case == 'changed' and name == 'ghost.json' else b''))
                    if case == 'extra':
                        out.writestr('private.log', b'fixture')
                with patch.object(sys, 'argv', ['check_release', '--package', str(package)]), contextlib.redirect_stdout(io.StringIO()):
                    if case == 'clean':
                        release.main()
                    else:
                        with self.assertRaises(ValueError):
                            release.main()

    def test_forge_generated_icon_is_allowed_and_validated(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / 'fixture.cindy'
            with ZipFile(package, 'w') as out:
                for name in release.PAYLOAD:
                    out.writestr(name, (release.SOURCE / name).read_bytes())
                out.writestr('icon.png', b'\x89PNG\r\n\x1a\nfixture')
            with patch.object(sys, 'argv', ['check_release', '--package', str(package)]), contextlib.redirect_stdout(io.StringIO()):
                release.main()

    def test_roadmap_is_plan_and_states_runtime_boundaries(self):
        roadmap = (release.ROOT / 'ROADMAP.md').read_text(encoding='utf-8')
        candidate = json.loads((release.SOURCE / 'ghost.json').read_text(encoding='utf-8'))
        for marker in ('Phase 1', 'Phase 2', 'Phase 3', 'Phase 4', 'Multica GUI 关闭', 'Cindy 看板关闭', 'Cindy 应用完全退出', f"{candidate['version']} 是开发候选"):
            self.assertIn(marker, roadmap)
        self.assertIn('不代表当前版本已经实现', (release.ROOT / 'README.md').read_text(encoding='utf-8'))
