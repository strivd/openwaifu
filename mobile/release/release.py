"""Prepare or verify one hosted phone build. Run from mobile/ with Python 3."""
import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import zipfile

APP_ID = 'com.strivd.openwaifu'
EXTENSION = APP_ID + '.ReplyNotification'
GROUP = 'group.' + APP_ID + '.portraits'


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def value(name):
    result = os.environ.get(name)
    require(result and result.strip(), 'Missing ' + name)
    return result


def decode(name):
    try:
        return base64.b64decode(value(name), validate=True)
    except ValueError:
        raise SystemExit('Invalid base64 for ' + name) from None


def version():
    name, number = value('VERSION'), value('BUILD_NUMBER')
    require(re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', name),
            'Use a numeric marketing version such as 1.0.0')
    require(re.fullmatch(r'[1-9][0-9]{0,3}', number), 'Build number must be between 1 and 9999')
    return name, number


def prepare(platform):
    version()
    project = value('OPENWAIFU_HOSTED_FIREBASE_PROJECT')
    require(value('OPENWAIFU_APP_ID') == APP_ID, 'Official releases require the registered app ID')
    require(not any(key in os.environ for key in ('VITE_OPENWAIFU_PUSH_RELAY', 'VITE_OPENWAIFU_LEGACY_PUSH_RELAY',
                                                 'OPENWAIFU_HIYORI_VOICE_DIR', 'OPENWAIFU_LIVE2D_DIR')),
            'Remove local overrides from the release environment')
    require(value('SIGNING_CONFIGURED') == 'true', 'Missing signing secrets. See mobile/release/README.md.')
    require(value('HAS_MODEL_TOKEN') == 'true', 'Missing HF_TOKEN')
    folder = Path(value('RUNNER_TEMP')) / 'firebase'
    client = decode('FIREBASE_CLIENT_BASE64')
    try:
        if platform == 'android':
            filename = 'google-services.json'
            data = json.loads(client)
            config = next(c for c in data['client'] if c['client_info']['android_client_info']['package_name'] == APP_ID)
            valid = (data['project_info']['project_id'] == project and data['project_info']['project_number']
                     and config['client_info']['mobilesdk_app_id'] and config['api_key'][0]['current_key'])
        else:
            filename = 'GoogleService-Info.plist'
            data = plistlib.loads(client)
            valid = (data['PROJECT_ID'] == project and data['BUNDLE_ID'] == APP_ID
                     and data['GOOGLE_APP_ID'] and data['GCM_SENDER_ID'] and data['API_KEY'])
    except Exception:
        # Parsers can include input bytes in their exception text.
        valid = False
    require(valid, 'Firebase client must match the official app and hosted sender project')
    folder.mkdir(mode=0o700)
    (folder / filename).write_bytes(client)
    with open(value('GITHUB_ENV'), 'a') as env:
        print('OPENWAIFU_FIREBASE_DIR=' + str(folder), file=env)
        print('OPENWAIFU_NEUTTS_DIR=' + str(folder.parent / 'model'), file=env)


def android_version():
    name, number = version()
    file = Path('android/app/build.gradle')
    text = file.read_text()
    for key, val in [('versionCode', number), ('versionName', '"' + name + '"')]:
        text, count = re.subn(r'(?m)^(\s*' + key + r') .+$', lambda m: m[1] + ' ' + val, text)
        require(count == 1, 'Unexpected Capacitor Android version settings')
    file.write_text(text)


def check_assets(archive, prefix):
    for resource in ['public/Hiyori/Hiyori.model3.json', 'public/Ren/Ren.model3.json',
                     'LocalSpeech/Hiyori.mtv', 'LocalSpeech/Ren.mtv', 'LocalSpeech/japanese/sys.dic',
                     'LocalSpeech/neutts-backbone-q8_0.gguf', 'LocalSpeech/neutts-decoder-q8_0.gguf',
                     'LocalSpeech/NOTICE.txt', 'LocalSpeech/LICENSE']:
        require(archive.getinfo(prefix + resource).file_size > 0, 'Missing resource ' + resource)
    hosted = json.loads(Path('../relay/hosted.json').read_text())['origin'].encode()
    require(any(hosted in archive.read(path) for path in archive.namelist()
                if path.startswith(prefix + 'public/assets/') and path.endswith('.js')),
            'The packaged app is missing its hosted relay')


def output(extension):
    name, number = version()
    directory = Path(value('RUNNER_TEMP')) / 'signed'
    directory.mkdir(mode=0o700)
    return directory / f'OpenWaifu-{name}-{number}.{extension}'


def checksum(file):
    digest = hashlib.sha256()
    with file.open('rb') as src:
        for block in iter(lambda: src.read(1024 * 1024), b''):
            digest.update(block)
    line = digest.hexdigest() + '  ' + file.name
    file.with_suffix(file.suffix + '.sha256').write_text(line + '\n')
    print(line)


def sign_android():
    name, number = version()
    sdk = Path(value('ANDROID_HOME')) / 'build-tools' / value('BUILD_TOOLS')
    apk = Path('android/app/build/outputs/apk/release/app-release-unsigned.apk')
    require(apk.is_file(), 'Expected the unsigned release APK from :app:assembleRelease')
    for key in ('ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_PASSWORD', 'ANDROID_KEY_ALIAS'):
        value(key)
    signed = output('apk')
    with tempfile.TemporaryDirectory(dir=value('RUNNER_TEMP')) as tmp:
        store, aligned = Path(tmp) / 'keystore', Path(tmp) / 'aligned.apk'
        store.write_bytes(decode('ANDROID_KEYSTORE_BASE64'))
        subprocess.run([sdk / 'zipalign', '-P', '16', '-f', '4', apk, aligned], check=True)
        # Passwords are read by apksigner directly from the signing step environment.
        subprocess.run([sdk / 'apksigner', 'sign', '--v4-signing-enabled', 'false', '--ks', store, '--ks-key-alias', value('ANDROID_KEY_ALIAS'),
                        '--ks-pass', 'env:ANDROID_KEYSTORE_PASSWORD', '--key-pass', 'env:ANDROID_KEY_PASSWORD',
                        '--out', signed, aligned], check=True)
    subprocess.run([sdk / 'zipalign', '-c', '-P', '16', '4', signed], check=True)
    cert = subprocess.check_output([sdk / 'apksigner', 'verify', '--print-certs', signed])
    require(b'android debug' not in cert.lower(), 'Refusing the Android debug certificate')
    badging = subprocess.check_output([sdk / 'aapt', 'dump', 'badging', signed], text=True)
    require(f"package: name='{APP_ID}' versionCode='{number}' versionName='{name}'" in badging
            and 'application-debuggable' not in badging, 'Incorrect release version, ID or debugging enabled')
    manifest = subprocess.check_output([sdk / 'aapt', 'dump', 'xmltree', signed, 'AndroidManifest.xml'])
    resources = subprocess.check_output([sdk / 'aapt', 'dump', '--values', 'resources', signed])
    require(b'ReplyService' in manifest and b'com.google.firebase.MESSAGING_EVENT' in manifest
            and b'google_app_id' in resources and value('OPENWAIFU_HOSTED_FIREBASE_PROJECT').encode() in resources,
            'Missing hosted Firebase messaging service or resources')
    with zipfile.ZipFile(signed) as archive:
        check_assets(archive, 'assets/')
        for lib in ('neutts', 'openwaifu_iroh', 'openwaifu_bridge', 'openwaifu_speech'):
            require(archive.getinfo('lib/arm64-v8a/lib' + lib + '.so').file_size, 'Missing ' + lib)
    checksum(signed)


if __name__ == '__main__':
    os.umask(0o077)
    task = sys.argv[1]
    if task in ('android', 'ios'):
        prepare(task)
    elif task == 'android-version':
        android_version()
    elif task == 'sign-android':
        sign_android()
    else:
        raise SystemExit('Unknown release task')
