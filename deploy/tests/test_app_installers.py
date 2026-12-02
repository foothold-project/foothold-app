"""deploy/build_app_installers.py: PC ZIP 내용, 서버 주소 검사, 서버가 읽는 자리 (apps/<kind>/manifest.json)."""
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from deploy import build_app_installers as B


class AppInstallersTest(unittest.TestCase):
    def test_origin_must_be_a_bare_https_origin(self):
        self.assertEqual(B.server_origin('https://app.example.dev/'), 'https://app.example.dev')
        self.assertEqual(B.server_origin('https://10.0.0.5:8443'), 'https://10.0.0.5:8443')
        for bad in ('http://app.example.dev', 'https://app.example.dev/x', 'https://u:p@app.example.dev',
                    "https://app.example.dev'; calc", 'https://app.example.dev?q=1', 'app.example.dev'):
            with self.assertRaises(SystemExit, msg=bad):
                B.server_origin(bad)

    def test_pc_zip_carries_the_origin_and_windows_scripts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, version = B.build_pc(Path(tmp), 'https://app.example.dev', 'abcd1234')
            self.assertEqual(path.name, 'FOOTHOLD-PC-abcd1234.zip')
            with zipfile.ZipFile(path) as archive:
                names = set(archive.namelist())
                self.assertEqual(names, {f'FOOTHOLD-PC/{n}' for n in (*B.PC_FILES, 'foothold.ico', 'README.txt')})
                script = archive.read('FOOTHOLD-PC/install.ps1')
                self.assertTrue(script.startswith(b'\xef\xbb\xbf'))  # PowerShell 5.1 reads UTF-8 only with a BOM
                self.assertIn(b"$Origin = 'https://app.example.dev'", script)
                self.assertNotIn(b'__FH_ORIGIN__', script)
                self.assertNotIn(b'\n', script.replace(b'\r\n', b''))
                self.assertTrue(archive.read('FOOTHOLD-PC/foothold.ico').startswith(b'\x00\x00\x01\x00'))
            self.assertEqual(version, 'pc · abcd1234')

    def test_place_writes_what_the_server_lists(self):
        from apps.server.fh_server.system_info import app_info
        with tempfile.TemporaryDirectory() as tmp:
            built = Path(tmp) / 'FOOTHOLD-PC-abcd1234.zip'
            built.write_bytes(b'PK\x05\x06' + b'\x00' * 18)
            (Path(tmp) / 'files/apps/pc').mkdir(parents=True)
            (Path(tmp) / 'files/apps/pc/FOOTHOLD-PC-old.zip').write_bytes(b'old')
            B.place(Path(tmp) / 'files', 'pc', built, 'pc · abcd1234')
            manifest = json.loads((Path(tmp) / 'files/apps/pc/manifest.json').read_text())
            self.assertEqual(manifest, {'version': 'pc · abcd1234', 'filename': built.name})
            info = app_info(Path(tmp) / 'files', 'pc')
            self.assertTrue(info.available)
            self.assertEqual((info.filename, info.version, info.size), (built.name, 'pc · abcd1234', 22))
            self.assertFalse(list((Path(tmp) / 'files/apps/pc').glob('*.part')))


if __name__ == '__main__':
    unittest.main()
