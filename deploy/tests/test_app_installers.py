"""deploy/build_app_installers.py: PC 설치 마법사 (NSIS), 서버 주소 검사, 서버가 읽는 자리 (apps/<kind>/manifest.json)."""
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest import mock

from deploy import build_app_installers as B


class AppInstallersTest(unittest.TestCase):
    def test_origin_must_be_a_bare_https_origin(self):
        self.assertEqual(B.server_origin('https://app.example.dev/'), 'https://app.example.dev')
        self.assertEqual(B.server_origin('https://10.0.0.5:8443'), 'https://10.0.0.5:8443')
        for bad in ('http://app.example.dev', 'https://app.example.dev/x', 'https://u:p@app.example.dev',
                    "https://app.example.dev'; calc", 'https://app.example.dev?q=1', 'app.example.dev'):
            with self.assertRaises(SystemExit, msg=bad):
                B.server_origin(bad)

    def test_pc_installer_gets_origin_version_and_brand_assets(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(B.subprocess, 'run') as run:
            run.side_effect = lambda cmd, check: Path(next(a for a in cmd if a.startswith('-DOUTFILE='))[10:]).write_bytes(b'MZ')
            path, version = B.build_pc(Path(tmp), 'https://app.example.dev', 'abcd1234', '/opt/nsis/makensis')
            cmd = run.call_args.args[0]
            self.assertEqual(cmd[0], '/opt/nsis/makensis')
            self.assertEqual(cmd[-1], str(B.PC / 'installer.nsi'))
            self.assertIn('-DORIGIN=https://app.example.dev', cmd)
            self.assertIn('-DVERSION=abcd1234', cmd)
            self.assertEqual((path.name, path.read_bytes(), version), ('FOOTHOLD-PC-abcd1234-setup.exe', b'MZ', 'pc · abcd1234'))
            assets = Path(tmp) / 'pc/assets'
            self.assertTrue((assets / 'foothold.ico').read_bytes().startswith(b'\x00\x00\x01\x00'))
            self.assertTrue((assets / 'welcome.bmp').read_bytes().startswith(b'BM'))
            self.assertFalse(list((Path(tmp) / 'pc').glob('*.part')))

    def test_installer_script_is_per_user_with_shortcuts_and_uninstall(self):
        nsi = (B.PC / 'installer.nsi').read_text(encoding='utf-8')
        for need in ('RequestExecutionLevel user', '$DESKTOP\\${NAME}.lnk', '$SMPROGRAMS\\${NAME}.lnk',
                     'WriteUninstaller', 'Section "Uninstall"', 'DeleteRegKey HKCU "${UNINST_KEY}"',
                     '!define MUI_ICON "${ASSETS}\\foothold.ico"', '--app=${ORIGIN}/'):
            self.assertIn(need, nsi)
        self.assertNotIn('RMDir /r "$INSTDIR"', nsi)  # 사용자가 고른 폴더를 통째로 지우지 않는다

    @unittest.skipUnless(shutil.which(os.environ.get('FH_MAKENSIS', 'makensis')), 'makensis 없음')
    def test_makensis_builds_a_windows_executable(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, _ = B.build_pc(Path(tmp), 'https://app.example.dev', 'abcd1234', os.environ.get('FH_MAKENSIS', 'makensis'))
            self.assertEqual(path.read_bytes()[:2], b'MZ')
            self.assertGreater(path.stat().st_size, 50_000)

    def test_place_writes_what_the_server_lists(self):
        from apps.server.fh_server.system_info import app_info
        with tempfile.TemporaryDirectory() as tmp:
            built = Path(tmp) / 'FOOTHOLD-PC-abcd1234-setup.exe'
            built.write_bytes(b'MZ' + b'\x00' * 20)
            (Path(tmp) / 'files/apps/pc').mkdir(parents=True)
            (Path(tmp) / 'files/apps/pc/FOOTHOLD-PC-old-setup.exe').write_bytes(b'old')
            B.place(Path(tmp) / 'files', 'pc', built, 'pc · abcd1234')
            manifest = json.loads((Path(tmp) / 'files/apps/pc/manifest.json').read_text())
            self.assertEqual(manifest, {'version': 'pc · abcd1234', 'filename': built.name})
            info = app_info(Path(tmp) / 'files', 'pc')
            self.assertTrue(info.available)
            self.assertEqual((info.filename, info.version, info.size), (built.name, 'pc · abcd1234', 22))
            self.assertFalse(list((Path(tmp) / 'files/apps/pc').glob('*.part')))


if __name__ == '__main__':
    unittest.main()
