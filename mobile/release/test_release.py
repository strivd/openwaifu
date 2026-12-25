"""Only generated fixtures. These tests never import a signing identity."""
import base64
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

from ios import profile_settings
from release import APP_ID, EXTENSION, GROUP, prepare, version


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        env = patch.dict(os.environ, {
            'VERSION': '1.2.3', 'BUILD_NUMBER': '99', 'RUNNER_TEMP': temp.name,
            'OPENWAIFU_APP_ID': APP_ID, 'OPENWAIFU_HOSTED_FIREBASE_PROJECT': 'demo',
            'SIGNING_CONFIGURED': 'true', 'HAS_MODEL_TOKEN': 'true',
            'GITHUB_ENV': str(self.directory / 'environment')
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def test_version_and_build_number(self):
        self.assertEqual(version(), ('1.2.3', '99'))
        for key, invalid in [('VERSION', '1.0.0-beta'), ('VERSION', '../app'), ('BUILD_NUMBER', '012'),
                             ('BUILD_NUMBER', '0'), ('BUILD_NUMBER', '10000'), ('BUILD_NUMBER', '1\n2')]:
            with patch.dict(os.environ, {key: invalid}), self.assertRaises(SystemExit):
                version()

    def test_android_client(self):
        data = json.dumps({'project_info': {'project_number': '42', 'project_id': 'demo'}, 'client': [
            {'client_info': {'android_client_info': {'package_name': APP_ID}, 'mobilesdk_app_id': 'app'},
             'api_key': [{'current_key': 'test'}]}]}).encode()
        os.environ['FIREBASE_CLIENT_BASE64'] = base64.b64encode(data).decode()
        prepare('android')
        self.assertEqual((self.directory / 'firebase/google-services.json').read_bytes(), data)
        self.assertNotIn('FIREBASE_CLIENT_BASE64', (self.directory / 'environment').read_text())

    def test_hosted_only(self):
        data = plistlib.dumps({'BUNDLE_ID': APP_ID, 'PROJECT_ID': 'demo', 'GOOGLE_APP_ID': 'app',
                                'GCM_SENDER_ID': '42', 'API_KEY': 'test'})
        os.environ['FIREBASE_CLIENT_BASE64'] = base64.b64encode(data).decode()
        for key, invalid in [('OPENWAIFU_HOSTED_FIREBASE_PROJECT', 'another'), ('OPENWAIFU_APP_ID', 'test'),
                             ('VITE_OPENWAIFU_PUSH_RELAY', ''), ('FIREBASE_CLIENT_BASE64', 'invalid'),
                             ('SIGNING_CONFIGURED', 'false'), ('HAS_MODEL_TOKEN', 'false')]:
            with patch.dict(os.environ, {key: invalid}), self.assertRaises(SystemExit):
                prepare('ios')
        self.assertFalse((self.directory / 'firebase').exists())
        prepare('ios')
        self.assertEqual((self.directory / 'firebase/GoogleService-Info.plist').read_bytes(), data)

    def test_app_store_profiles(self):
        team = 'EXAMPLE123'
        uuid = '00000000-1111-2222-3333-444444444444'
        ent = {'com.apple.developer.team-identifier': team, 'application-identifier': team + '.' + APP_ID,
               'com.apple.security.application-groups': [GROUP], 'aps-environment': 'production',
               'com.apple.developer.usernotifications.communication': True, 'beta-reports-active': True}
        profile = {'TeamIdentifier': [team], 'UUID': uuid, 'Entitlements': ent,
                   'ExpirationDate': datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=1)}
        self.assertEqual(profile_settings(profile, APP_ID), (team, uuid))
        for key, invalid in [('ProvisionedDevices', ['device']), ('ProvisionsAllDevices', True),
                             ('ExpirationDate', datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=1))]:
            with self.assertRaises(SystemExit):
                profile_settings({**profile, key: invalid}, APP_ID)
        for key, invalid in [('aps-environment', 'development'), ('get-task-allow', True),
                             ('beta-reports-active', False), ('com.apple.security.application-groups', []),
                             ('com.apple.developer.usernotifications.communication', False)]:
            with patch.dict(ent, {key: invalid}), self.assertRaises(SystemExit):
                profile_settings(profile, APP_ID)
        with self.assertRaises(SystemExit):
            profile_settings(profile, EXTENSION)
        del ent['aps-environment']
        del ent['com.apple.developer.usernotifications.communication']
        ent['application-identifier'] = team + '.' + EXTENSION
        self.assertEqual(profile_settings(profile, EXTENSION), (team, uuid))
