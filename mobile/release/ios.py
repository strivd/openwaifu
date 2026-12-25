"""Archive and export for TestFlight or App Store Connect on a fresh GitHub macOS runner."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import subprocess
import tempfile
import zipfile

from release import (APP_ID, EXTENSION, GROUP, check_assets, checksum, decode,
                     output, require, value, version)


def check_entitlements(ent, bundle, team):
    require(ent.get('com.apple.developer.team-identifier') == team and
            ent.get('application-identifier', '').partition('.')[2] == bundle and
            GROUP in ent.get('com.apple.security.application-groups', []) and
            not ent.get('get-task-allow'), 'Wrong production entitlements for ' + bundle)
    if bundle == APP_ID:
        require(ent.get('aps-environment') == 'production' and
                ent.get('com.apple.developer.usernotifications.communication') is True,
                'Enable production push and Communication Notifications on the app')


def profile_settings(profile, bundle):
    require('ProvisionedDevices' not in profile and not profile.get('ProvisionsAllDevices')
            and profile['ExpirationDate'] > datetime.now(timezone.utc).replace(tzinfo=None)
            and profile['Entitlements'].get('beta-reports-active') is True,
            'Expected an unexpired App Store Connect profile for ' + bundle)
    team = profile['TeamIdentifier'][0]
    require(re.fullmatch('[A-Z0-9]{10}', team) and re.fullmatch('[0-9A-Fa-f-]{36}', profile['UUID']),
            'Invalid profile identifiers')
    check_entitlements(profile['Entitlements'], bundle, team)
    return team, profile['UUID']


def configure_project(team, profiles):
    # The app and its extension need different profiles. Keep overrides off
    # the Swift package targets, which must manage their own resource bundles.
    name, number = version()
    path = Path('ios/App/App.xcodeproj/project.pbxproj')
    project = json.loads(subprocess.check_output(['plutil', '-convert', 'json', '-o', '-', path]))
    configured = set()
    for item in project['objects'].values():
        if item['isa'] != 'XCBuildConfiguration' or item['name'] != 'Release':
            continue
        settings = item['buildSettings']
        bundle = settings.get('PRODUCT_BUNDLE_IDENTIFIER')
        if bundle in profiles:
            settings.update(CODE_SIGN_STYLE='Manual', DEVELOPMENT_TEAM=team,
                            CODE_SIGN_IDENTITY='Apple Distribution',
                            PROVISIONING_PROFILE_SPECIFIER=profiles[bundle],
                            MARKETING_VERSION=name, CURRENT_PROJECT_VERSION=number)
            configured.add(bundle)
    require(configured == {APP_ID, EXTENSION}, 'Expected the app and the notification service extension')
    path.write_bytes(plistlib.dumps(project, sort_keys=False))
    return dict(method='app-store-connect', destination='export', signingStyle='manual',
                teamID=team, provisioningProfiles=profiles, signingCertificate='Apple Distribution',
                manageAppVersionAndBuildNumber=False, uploadSymbols=False)


def verify(ipa, tmp, team):
    with zipfile.ZipFile(ipa) as archive:
        check_assets(archive, 'Payload/App.app/')
    subprocess.run(['ditto', '-x', '-k', ipa, tmp / 'unpacked'], check=True)
    app = tmp / 'unpacked/Payload/App.app'
    subprocess.run(['codesign', '--verify', '--deep', '--strict', app], check=True)
    for path, bundle in [(app, APP_ID), (app / 'PlugIns/ReplyNotification.appex', EXTENSION)]:
        info = plistlib.loads((path / 'Info.plist').read_bytes())
        require(info['CFBundleIdentifier'] == bundle and
                (info['CFBundleShortVersionString'], info['CFBundleVersion']) == version(),
                'Unexpected ID or version for ' + bundle)
        if bundle == APP_ID:
            client = plistlib.loads((app / 'GoogleService-Info.plist').read_bytes())
            require(info.get('OpenWaifuPush') is True and client['BUNDLE_ID'] == APP_ID and
                    client['PROJECT_ID'] == value('OPENWAIFU_HOSTED_FIREBASE_PROJECT'),
                    'Unexpected Firebase client or push setting')
        signed = subprocess.check_output(['codesign', '-d', '--entitlements', '-', '--xml', path])
        check_entitlements(plistlib.loads(signed), bundle, team)


def keychain(*args):
    # security takes passwords as arguments. Never echo the command, its
    # arguments, or a CalledProcessError containing them into Actions logs.
    result = subprocess.run(['security', *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(result.returncode == 0, 'macOS signing setup failed at ' + args[0])


def sign(tmp):
    installed = []
    profiles = {}
    kc = str(tmp / 'release.keychain-db')
    p12 = tmp / 'distribution.p12'
    p12.write_bytes(decode('IOS_DISTRIBUTION_P12_BASE64'))
    password = value('IOS_DISTRIBUTION_P12_PASSWORD')
    credentials = {APP_ID: decode('IOS_APP_PROFILE_BASE64'), EXTENSION: decode('IOS_EXTENSION_PROFILE_BASE64')}
    for key in list(os.environ):
        if key.startswith('IOS_'):
            del os.environ[key]
    # Xcode 16 and later use the Developer/Xcode folder for provisioning profiles.
    folder = Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
    folder.mkdir(parents=True, exist_ok=True)
    key = secrets.token_hex(32)
    keychain('create-keychain', '-p', key, kc)
    try:
        keychain('set-keychain-settings', '-lut', '7200', kc)
        keychain('unlock-keychain', '-p', key, kc)
        keychain('import', str(p12), '-k', kc, '-P', password, '-T', '/usr/bin/codesign')
        p12.unlink()
        keychain('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', key, kc)
        keychain('list-keychains', '-d', 'user', '-s', kc)
        teams = set()
        for bundle, blob in credentials.items():
            data = subprocess.check_output(['security', 'cms', '-D'], input=blob)
            team, uuid = profile_settings(plistlib.loads(data), bundle)
            teams.add(team)
            profiles[bundle] = uuid
            path = folder / (uuid + '.mobileprovision')
            with path.open('xb') as f:
                installed.append(path)
                f.write(blob)
        require(len(teams) == 1, 'Use the same team for both profiles')
        team = teams.pop()
        export = tmp / 'ExportOptions.plist'
        export.write_bytes(plistlib.dumps(configure_project(team, profiles)))
        archive = tmp / 'OpenWaifu.xcarchive'
        subprocess.run(['xcodebuild', '-quiet', '-project', 'ios/App/App.xcodeproj', '-scheme', 'App',
                        '-configuration', 'Release', '-destination', 'generic/platform=iOS',
                        '-archivePath', archive, 'archive'], check=True)
        subprocess.run(['xcodebuild', '-quiet', '-exportArchive', '-archivePath', archive,
                        '-exportOptionsPlist', export, '-exportPath', tmp / 'export'], check=True)
        ipa, = (tmp / 'export').glob('*.ipa')
        verify(ipa, tmp, team)
        signed = output('ipa')
        ipa.rename(signed)
        checksum(signed)
    finally:
        for path in installed:
            path.unlink(missing_ok=True)
        keychain('delete-keychain', kc)


if __name__ == '__main__':
    require(os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and os.environ.get('GITHUB_ACTIONS') == 'true',
            'Run iOS signing on a fresh GitHub-hosted runner only')
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir=value('RUNNER_TEMP')) as temp:
        sign(Path(temp))
