import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]

class ReleaseMetadata(unittest.TestCase):
    def test_candidate_record_is_reproducible_and_rejects_moved_tag(self):
        with tempfile.TemporaryDirectory() as tmp:
            record=Path(tmp)/'metadata.json'
            package=Path(tmp)/'candidate.cindy'
            package.write_bytes(b'isolated-package')
            version=json.loads((ROOT/'plugin'/'ghost.json').read_text(encoding='utf-8'))['version']
            args=[sys.executable,'scripts/verify_release_metadata.py','--tag',f'v{version}-rc.1',
                  '--commit','a'*40,'--package',str(package),'--ci-url','https://github.com/tangjialang/cindy-multica/actions/runs/1',
                  '--record',str(record)]
            subprocess.run(args,cwd=ROOT,check=True,capture_output=True,text=True)
            self.assertEqual(json.loads(record.read_text(encoding='utf-8'))['status'],'candidate')
            moved=args.copy();moved[moved.index('a'*40)]='b'*40
            result=subprocess.run(moved,cwd=ROOT,capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0)

if __name__=='__main__': unittest.main()
