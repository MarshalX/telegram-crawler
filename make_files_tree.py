import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import platform
import plistlib
import random
import re
import shutil
import struct
import unicodedata
import uuid
import zipfile
from string import punctuation, whitespace
from time import time
from typing import Any, List, Optional
from xml.etree import ElementTree

import aiofiles
import httpx
import uvloop

import ccl_bplist

# macOS beta Sparkle deltas (mac-updates.telegram.org/beta/*.delta, listed in versions.xml).
# Unknown ext makes _crawl treat the url as an html page, utf-8 decode fails and it retries forever
mimetypes.add_type('application/octet-stream', '.delta')

PROTOCOL = 'https://'
ILLEGAL_PATH_CHARS = punctuation.replace('.', '') + whitespace
ILLEGAL_FILENAME_REGEX = re.compile(
    r'[<>:"\\|?*\x00-\x1f]|[. ]\Z|'
    r'^(?=(?:aux|con|conin\$|conout\$|com[1-9]|lpt[1-9]|nul|prn) *(?:[.:]|\Z)).',
    re.IGNORECASE,
)

CRAWL_STATUS_CODE_EXCLUSIONS = {
    'webappinternal.telegram.org/botfather',
    'webappinternal.telegram.org/stickers',
}

DYNAMIC_PART_MOCK = 'telegram-crawler'

INPUT_FILENAME = os.environ.get('INPUT_FILENAME', 'tracked_links.txt')
INPUT_RES_FILENAME = os.environ.get('INPUT_RES_FILENAME', 'tracked_res_links.txt')
INPUT_TR_FILENAME = os.environ.get('INPUT_TR_FILENAME', 'tracked_tr_links.txt')
OUTPUT_FOLDER = os.environ.get('OUTPUT_FOLDER', 'data/')
OUTPUT_MTPROTO_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_MTPROTO_FOLDER', 'server/'))
OUTPUT_SITES_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_SITES_FOLDER', 'web/'))
OUTPUT_CLIENTS_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_CLIENTS_FOLDER', 'client/'))
OUTPUT_RESOURCES_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_RESOURCES_FOLDER', 'web_res/'))
OUTPUT_TRANSLATIONS_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_TRANSLATIONS_FOLDER', 'web_tr/'))
OUTPUT_MINI_APPS_FOLDER = os.path.join(OUTPUT_FOLDER, os.environ.get('OUTPUT_MINI_APPS_FOLDER', 'mini_app/'))

TRANSLATIONS_EN_CATEGORY_URL_REGEX = r'/en/[a-z_]+/[a-z_]+$'

PAGE_GENERATION_TIME_REGEX = r'<!-- page generated in .+ -->'
PAGE_API_HASH_REGEX = r'\?hash=[a-z0-9]+'
PAGE_API_HASH_TEMPLATE = f'?hash={DYNAMIC_PART_MOCK}'
TON_RATE_REGEX = r'"tonRate":"[.0-9]+"'
TON_RATE_TEMPLATE = f'"tonRate":"{DYNAMIC_PART_MOCK}"'
APK_BETA_TOKEN_REGEX = r'apk\?token=.*?"'
APK_BETA_TOKEN_TEMPLATE = f'apk?token={DYNAMIC_PART_MOCK}"'
TURNSTILE_CDATA_REGEX = r'data-cdata="[^"]+"'
TURNSTILE_CDATA_TEMPLATE = f'data-cdata="{DYNAMIC_PART_MOCK}"'
PASSPORT_SSID_REGEX = r'passport_ssid=[a-z0-9]+_[a-z0-9]+_[a-z0-9]+'
PASSPORT_SSID_TEMPLATE = f'passport_ssid={DYNAMIC_PART_MOCK}'
NONCE_REGEX = r'"nonce":"[a-z0-9]+_[a-z0-9]+_[a-z0-9]+'
NONCE_TEMPLATE = f'"nonce":"{DYNAMIC_PART_MOCK}'
JS_API_HASH_REGEX = r'(apiHash = ")[a-f0-9]+(?=")'
JS_NONCE_REGEX = r'(nonce: ")[a-f0-9]+(?=")'
JS_TOKEN_TEMPLATE = rf'\g<1>{DYNAMIC_PART_MOCK}'
PROXY_CONFIG_SUB_NET_REGEX = r'\d+\.\d+:8888;'
PROXY_CONFIG_SUB_NET_TEMPLATE = 'X.X:8888;'
TRANSLATE_SUGGESTION_REGEX = r'<div class="tr-value-suggestion">(.?)+</div>'
SPARKLE_SIG_REGEX = r';sig=(.*?);'
SPARKLE_SE_REGEX = r';se=(.*?);'
SPARKLE_SIG_TEMPLATE = f';sig={DYNAMIC_PART_MOCK};'
SPARKLE_SE_TEMPLATE = f';se={DYNAMIC_PART_MOCK};'

STEL_DEV_LAYER = 190

TIMEOUT = httpx.Timeout(  # mediumly sized from link collector
    60,
    connect=30,
    pool=None,
)
CRAWL_CONCURRENCY = 50
TRANSPORT_LIMITS = httpx.Limits(max_connections=CRAWL_CONCURRENCY, max_keepalive_connections=0)
TRANSPORT_LOCAL_ADDRESS = '0.0.0.0'
# same retryable set as the link collector; ProtocolError covers truncated bodies (RemoteProtocolError)
RETRYABLE_HTTPX_ERRORS = (httpx.ProtocolError, httpx.TimeoutException, httpx.NetworkError)
HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:99.0) Gecko/20100101 Firefox/99.0',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.5',
    'Accept-Encoding': 'gzip, deflate, br',
    'DNT': '1',
    'Connection': 'keep-alive',
    'Cookie': f'stel_ln=en; stel_dev_layer={STEL_DEV_LAYER}',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Cache-Control': 'max-age=0',
    'TE': 'trailers',
}

logging.basicConfig(format='%(asctime)s %(levelname)s - %(message)s', level=logging.INFO)
logging.getLogger('httpx').setLevel(logging.WARNING)
logger = logging.getLogger(__name__)


def get_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def download_file(url: str, path: str, session: httpx.AsyncClient):
    while True:
        try:
            await _download_file(url, path, session)
        except RETRYABLE_HTTPX_ERRORS:
            logger.warning(f'[download] Retrying {url}')
            await asyncio.sleep(1)
        else:
            break


async def _download_file(url: str, path: str, session: httpx.AsyncClient):
    params = {'tgcrawlNoCache': uuid.uuid4().hex}
    start_time = time()

    async with session.stream('GET', url, params=params) as response:
        # str(response.url) is the final URL after redirects: for tg APKs it exposes the CDN host
        # (cdnX.telesco.pe) that actually served us
        final_url = str(response.url).split('?')[0]
        expected_size = response.headers.get('Content-Length', 'unknown')

        if response.status_code != 200:
            logger.warning(f'[download] {url} -> {final_url}: skip cuz status {response.status_code}')
            return

        logger.info(f'[download] {url} -> {final_url}: {expected_size} bytes expected')

        content = bytearray()
        try:
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
        except httpx.HTTPError as e:
            logger.error(
                f'[download] {url} -> {final_url}: {e.__class__.__name__}: {e}. '
                f'Got {len(content)} of {expected_size} bytes in {time() - start_time:.1f} sec'
            )
            raise

    logger.info(f'[download] {url}: OK, {len(content)} bytes in {time() - start_time:.1f} sec')

    async with aiofiles.open(path, mode='wb') as f:
        await f.write(content)


async def track_additional_files(
        files_to_track: List[str],
        input_dir_name: str,
        output_dir_name: str,
        encoding='utf-8',
        save_hash_only=False,
        replace_ids=True,
):
    for file in files_to_track:
        input_path = os.path.join(input_dir_name, file)
        if save_hash_only:
            async with aiofiles.open(input_path, mode='rb') as rb_file:
                content = get_hash(await rb_file.read())
        else:
            async with aiofiles.open(input_path, mode='rb') as rb_file:
                raw = await rb_file.read()

            if raw.startswith(b'bplist'):
                # newer builds ship Localizable.strings as a binary plist; dump as classic .strings, sorted
                def esc(s):
                    return str(s).replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')

                strings = plistlib.loads(raw)
                text = ''.join(f'"{esc(k)}" = "{esc(strings[k])}";\n' for k in sorted(strings))
            else:
                text = raw.decode(encoding)

            content = re.sub(r'id=".*"', 'id="tgcrawl"', text) if replace_ids else text

        filename = os.path.join(output_dir_name, file)
        os.makedirs(os.path.dirname(filename), exist_ok=True)
        async with aiofiles.open(filename, 'w', encoding='utf-8') as w_file:
            await w_file.write(content)


def list_files_recursively(root: str) -> List[str]:
    return sorted(
        os.path.relpath(os.path.join(dir_path, file), root) for dir_path, _, files in os.walk(root) for file in files
    )


MACOS_INFO_PLIST_VOLATILE_KEYS = {'CFBundleVersion', 'CFBundleShortVersionString', 'BuildMachineOSBuild'}


def convert_macos_info_plist(path: str) -> None:
    with open(path, 'rb') as f:
        info = plistlib.load(f)

    # build number and toolchain (DT*) keys change on every build
    info = {k: v for k, v in info.items() if k not in MACOS_INFO_PLIST_VOLATILE_KEYS and not k.startswith('DT')}
    with open(path, 'w', encoding='utf-8') as f:
        f.write(json.dumps(info, indent=4, sort_keys=True, ensure_ascii=False, default=str))


def convert_macos_app_intents(path: str) -> None:
    # lists of objects (like resolvableInputTypes) are serialized in random order on every build
    def normalize(obj):
        if isinstance(obj, dict):
            return {k: normalize(v) for k, v in obj.items()}
        if isinstance(obj, list):
            items = [normalize(v) for v in obj]
            if all(isinstance(v, dict) for v in items):
                items.sort(key=lambda v: json.dumps(v, sort_keys=True))
            return items
        return obj

    with open(path, encoding='utf-8') as f:
        actions = normalize(json.load(f))
    with open(path, 'w', encoding='utf-8') as f:
        f.write(json.dumps(actions, indent=4, sort_keys=True, ensure_ascii=False))


async def get_download_link_of_latest_macos_release(remote_updates_manifest_url: str, session: httpx.AsyncClient) -> Optional[str]:
    response = await session.get(remote_updates_manifest_url)
    if response.status_code != 200:
        logger.error(f'Error {response.status_code} while fetching {remote_updates_manifest_url}')
        return None

    try:
        response = response.text  # we do expect XML here
    except Exception as e:
        logger.error(f'Error processing response: {e}')
        return None

    if not isinstance(response, str) and not response.lstrip().startswith('<rss'):
        logger.error('Response is not a valid XML string')
        return None

    root = ElementTree.fromstring(response)
    item = root.find('.//item')
    if item is not None:
        enclosure = item.find('enclosure')
        if enclosure is not None:
            return enclosure.get('url')

    return None


async def download_telegram_macos_beta_and_extract_resources(session: httpx.AsyncClient):
    remote_updates_manifest_url = 'https://mac-updates.telegram.org/beta/versions.xml'
    download_url = await get_download_link_of_latest_macos_release(remote_updates_manifest_url, session)

    if not download_url:
        raise RuntimeError(f'[macos-beta] no download link in {remote_updates_manifest_url}')

    crawled_data_folder = os.path.join(OUTPUT_CLIENTS_FOLDER, 'macos-beta')
    client_folder_name = 'macos'
    client_archive_name = 'macos.zip'

    assets_output_dir = 'macos_assets'
    assets_filename = 'Assets.car'
    assets_extractor = 'acextract'

    tool_download_url = 'https://github.com/MarshalX/acextract/releases/download/3.0/acextract'

    if 'darwin' not in platform.system().lower():
        await download_file(download_url, client_archive_name, session)
    else:
        await asyncio.gather(
            download_file(download_url, client_archive_name, session),
            download_file(tool_download_url, assets_extractor, session),
        )

    # synced
    with zipfile.ZipFile(client_archive_name, 'r') as f:
        f.extractall(client_folder_name)

    resources_path = 'Telegram.app/Contents/Resources'
    localizable_path = f'{resources_path}/en.lproj/Localizable.strings'
    app_intents_path = f'{resources_path}/Metadata.appintents/extract.actionsdata'
    info_plist_path = 'Telegram.app/Contents/Info.plist'
    files_list_path = 'files.txt'

    await track_additional_files([localizable_path], client_folder_name, crawled_data_folder, 'utf-16')

    app_files = list_files_recursively(os.path.join(client_folder_name, 'Telegram.app'))
    with open(os.path.join(client_folder_name, files_list_path), 'w', encoding='utf-8') as f:
        f.write(''.join(f'{path}\n' for path in app_files))
    convert_macos_info_plist(os.path.join(client_folder_name, info_plist_path))

    text_files_to_track = [info_plist_path, files_list_path]
    if os.path.exists(os.path.join(client_folder_name, app_intents_path)):
        convert_macos_app_intents(os.path.join(client_folder_name, app_intents_path))
        text_files_to_track.append(app_intents_path)
    await track_additional_files(text_files_to_track, client_folder_name, crawled_data_folder, replace_ids=False)

    hash_of_files_to_track = [
        f'{resources_path}/{path}' for path in list_files_recursively(os.path.join(client_folder_name, resources_path))
    ]
    hash_of_files_to_track = [
        path for path in hash_of_files_to_track
        if path not in {f'{resources_path}/{assets_filename}', localizable_path, app_intents_path}
    ]
    await track_additional_files(hash_of_files_to_track, client_folder_name, crawled_data_folder, save_hash_only=True)

    def cleanup1():
        os.path.isdir(client_folder_name) and shutil.rmtree(client_folder_name)
        os.remove(client_archive_name)

    # .car crawler works only in macOS
    if 'darwin' not in platform.system().lower():
        cleanup1()
        return

    path_to_car = os.path.join(client_folder_name, resources_path, assets_filename)
    await (await asyncio.create_subprocess_exec('chmod', '+x', assets_extractor)).communicate()
    process = await asyncio.create_subprocess_exec(f'./{assets_extractor}', '-i', path_to_car, '-o', assets_output_dir)
    await process.communicate()

    def cleanup2():
        cleanup1()
        os.path.isdir(assets_output_dir) and shutil.rmtree(assets_output_dir)
        os.remove(assets_extractor)

    if process.returncode != 0:
        logger.error(f'[macos-beta] acextract failed with code {process.returncode}')
        cleanup2()
        raise RuntimeError('[macos-beta] acextract failed')

    _, _, hash_of_files_to_track = next(os.walk(assets_output_dir))
    await track_additional_files(
        hash_of_files_to_track,
        assets_output_dir,
        os.path.join(crawled_data_folder, assets_filename),
        save_hash_only=True
    )

    cleanup2()

    return  # the code below returns a random result depending on the system?

    executable_path = os.path.join(client_folder_name, 'Telegram.app/Contents/MacOS/Telegram')
    process = await asyncio.create_subprocess_exec(
        'strings', '-n', '7', '-arch', 'x86_64', '--', executable_path, stdout=asyncio.subprocess.PIPE
    )

    stdout = b''
    while process.returncode is None:
        stdout_part = await process.stdout.read(1024)
        if not stdout_part:
            break

        stdout += stdout_part

    if process.returncode != 0:
        cleanup2()
        return

    import string
    binary_strings = stdout.decode('utf-8').split('\n')
    special_chars = list(string.punctuation)
    valid_strings = []
    for binary_string in binary_strings:
        if sum([1 for char in binary_string if char in special_chars]) > 5:
            continue

        valid_strings.append(binary_string.strip())

    valid_strings = sorted(list(set(valid_strings)))
    with open(os.path.join(crawled_data_folder, 'strings.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(valid_strings))

    cleanup2()


async def download_telegram_ios_beta_and_extract_resources(session: httpx.AsyncClient):
    # TODO fetch version automatically
    # ref: https://docs.github.com/en/rest/releases/releases#get-the-latest-release
    version = '9.0.24102'

    download_url = f'https://github.com/MarshalX/decrypted-telegram-ios/releases/download/{version}/Telegram-{version}.ipa'
    tool_download_url = 'https://github.com/MarshalX/acextract/releases/download/3.0/acextract'

    ipa_filename = f'Telegram-{version}.ipa'
    assets_extractor = 'acextract_ios'
    assets_filename = 'Assets.car'
    assets_output_dir = 'ios_assets'
    client_folder_name = 'ios'
    crawled_data_folder = os.path.join(OUTPUT_CLIENTS_FOLDER, 'ios-beta')

    if 'darwin' not in platform.system().lower():
        await download_file(download_url, ipa_filename, session)
    else:
        await asyncio.gather(
            download_file(download_url, ipa_filename, session),
            download_file(tool_download_url, assets_extractor, session),
        )

    # synced
    with zipfile.ZipFile(ipa_filename, 'r') as f:
        f.extractall(client_folder_name)

    resources_path = 'Payload/Telegram.app'

    files_to_convert = [
        f'{resources_path}/en.lproj/Localizable.strings',
        f'{resources_path}/en.lproj/InfoPlist.strings',
        f'{resources_path}/en.lproj/AppIntentVocabulary.plist',
    ]
    for filename in files_to_convert:
        path = os.path.join(client_folder_name, filename)

        # synced cuz ccl_bplist works with file objects and doesn't support asyncio
        with open(path, 'rb') as r_file:
            plist = ccl_bplist.load(r_file)

        async with aiofiles.open(path, 'w', encoding='utf-8') as w_file:
            await w_file.write(json.dumps(plist, indent=4))

    files_to_track = files_to_convert + [
        f'{resources_path}/_CodeSignature/CodeResources',
        f'{resources_path}/SC_Info/Manifest.plist',
    ]
    await track_additional_files(files_to_track, client_folder_name, crawled_data_folder)

    resources_folder = os.path.join(client_folder_name, resources_path)
    crawled_resources_folder = os.path.join(crawled_data_folder, resources_path)
    _, _, hash_of_files_to_track = next(os.walk(resources_folder))
    await track_additional_files(
        hash_of_files_to_track, resources_folder, crawled_resources_folder, save_hash_only=True
    )

    def cleanup1():
        os.path.isdir(client_folder_name) and shutil.rmtree(client_folder_name)
        os.remove(ipa_filename)

    # sry for copy-paste from macos def ;d

    # .car crawler works only in macOS
    if 'darwin' not in platform.system().lower():
        cleanup1()
        return

    path_to_car = os.path.join(resources_folder, assets_filename)
    await (await asyncio.create_subprocess_exec('chmod', '+x', assets_extractor)).communicate()
    process = await asyncio.create_subprocess_exec(f'./{assets_extractor}', '-i', path_to_car, '-o', assets_output_dir)
    await process.communicate()

    def cleanup2():
        cleanup1()
        os.path.isdir(assets_output_dir) and shutil.rmtree(assets_output_dir)
        os.remove(assets_extractor)

    if process.returncode != 0:
        logger.error(f'[ios-beta] acextract failed with code {process.returncode}')
        cleanup2()
        raise RuntimeError('[ios-beta] acextract failed')

    for dir_path, _, hash_of_files_to_track in os.walk(assets_output_dir):
        await track_additional_files(
            # sry for this shit ;d
            [os.path.join(dir_path, file).replace(f'{assets_output_dir}/', '') for file in hash_of_files_to_track],
            assets_output_dir,
            os.path.join(crawled_data_folder, assets_filename),
            save_hash_only=True
        )

    cleanup2()


# since 12.10.2 the apk has no string names: assets/localization_<lang>.bin maps String.hashCode() of a name
# to its value. the official repo lags behind betas, the translations platform usually gets new keys first
ANDROID_STRINGS_XML_URL = (
    'https://raw.githubusercontent.com/TelegramMessenger/Telegram-Android/master/'
    'TMessagesProj/src/main/res/values/strings.xml'
)
ANDROID_TRANSLATION_KEYS_URL = (
    'https://raw.githubusercontent.com/MarshalX/telegram-crawler/data/data/web_tr/translation_keys.json'
)
ANDROID_PLURAL_FORMS = {'zero', 'one', 'two', 'few', 'many', 'other'}


def java_string_hash(value: str) -> int:
    h = 0
    utf16 = value.encode('utf-16-le')
    for (code_unit,) in struct.iter_unpack('<H', utf16):
        h = (31 * h + code_unit) & 0xFFFFFFFF

    return h - (1 << 32) if h & 0x80000000 else h


def parse_android_localization_bin(data: bytes) -> dict[int, str]:
    # int32 count, then per entry: int32 name hash + TL string
    count, = struct.unpack_from('<i', data, 0)
    offset = 4
    result = {}
    while offset < len(data):
        name_hash, = struct.unpack_from('<i', data, offset)
        offset += 4

        length = data[offset]
        header_size = 1
        if length == 254:
            length = int.from_bytes(data[offset + 1:offset + 4], 'little')
            header_size = 4

        start = offset + header_size
        result[name_hash] = data[start:start + length].decode('utf-8')
        offset += (header_size + length + 3) // 4 * 4

    if len(result) != count:
        raise RuntimeError(f'localization bin declares {count} entries, parsed {len(result)}')

    return result


async def get_android_string_names(session: httpx.AsyncClient) -> dict[int, str]:
    xml_path, json_path = 'android_strings.xml', 'android_translation_keys.json'
    await asyncio.gather(
        download_file(ANDROID_STRINGS_XML_URL, xml_path, session),
        download_file(ANDROID_TRANSLATION_KEYS_URL, json_path, session),
    )
    # download_file skips non-200 responses; without a source names would turn into hashes
    if not os.path.exists(xml_path) or not os.path.exists(json_path):
        raise RuntimeError('[android] failed to download string name sources')

    official_names = {e.get('name') for e in ElementTree.parse(xml_path).getroot() if e.get('name')}
    with open(json_path, encoding='utf-8') as f:
        translation_keys = json.load(f)
    os.remove(xml_path)
    os.remove(json_path)

    translation_names = set(translation_keys['android']) | set(translation_keys['android_x'])

    def with_plural_roots(names: set[str]) -> set[str]:
        return names | {n.rsplit('_', 1)[0] for n in names if n.rsplit('_', 1)[-1] in ANDROID_PLURAL_FORMS}

    # deterministic on hash collisions: official names win, then the smallest name
    result = {}
    for names in (with_plural_roots(official_names), with_plural_roots(translation_names)):
        for name in sorted(names):
            result.setdefault(java_string_hash(name), name)

    return result


def encode_android_xml_value(value: str) -> str:
    # port of apktool's ResXmlEncoders.encodeAsXmlValue to keep the strings.xml history comparable
    if not value:
        return value

    out = []
    if value[0] in '#@?':
        out.append('\\')

    is_in_style_tag = False
    start_pos = 0
    enclose = False
    was_space = True
    for c in value:
        if is_in_style_tag:
            if c == '>':
                is_in_style_tag = False
                start_pos = len(out) + 1
                enclose = False
        elif c == ' ':
            if was_space:
                enclose = True
            was_space = True
        else:
            was_space = False
            if c in '\\"':
                out.append('\\')
            elif c in '\'\n':
                enclose = True
            elif c == '<':
                is_in_style_tag = True
                if enclose:
                    out.insert(start_pos, '"')
                    out.append('"')
            elif unicodedata.category(c) == 'Cc' or 0xFFF0 <= ord(c) <= 0xFFFF:
                out.append(f'\\u{ord(c):04x}')
                continue
        out.append(c)

    if enclose or was_space:
        out.insert(start_pos, '"')
        out.append('"')

    return ''.join(out).replace('&', '&amp;').replace('<', '&lt;')


def has_multiple_non_positional_substitutions(value: str) -> bool:
    # port of apktool's ResXmlEncoders.hasMultipleNonPositionalSubstitutions, it adds formatted="false"
    non_positional, positional = 0, 0
    pos2, length = 0, len(value)
    while (pos := value.find('%', pos2)) != -1:
        pos2 = pos + 1
        if pos2 == length:
            non_positional += 1
            break

        c = value[pos2]
        pos2 += 1
        if c == '%':
            continue

        if '0' <= c <= '9' and pos2 < length:
            while True:
                c = value[pos2]
                pos2 += 1
                if not ('0' <= c <= '9' and pos2 < length):
                    break
            if c == '$':
                positional += 1
                continue

        non_positional += 1
        if non_positional >= 4:
            break

    return non_positional > 0 and non_positional + positional > 1


def build_android_strings_xml(resources_strings_xml: str, localization: dict[int, str], names: dict[int, str]) -> str:
    lines = {}

    # strings that are still android resources (AppName, androidx ones, ...) as apktool decoded them
    resource_lines = re.findall(
        r'^(    <string name="([^"]+)"(?:[^>]*/>|[^>]*>.*?</string>))$', resources_strings_xml, re.S | re.M
    )
    if len(resource_lines) != resources_strings_xml.count('<string '):
        raise RuntimeError('[android] unexpected apktool strings.xml layout')
    for line, name in resource_lines:
        lines[name] = line

    for name_hash, value in localization.items():
        name = names.get(name_hash, f'#{name_hash}')
        if name in lines:
            continue

        formatted = ' formatted="false"' if has_multiple_non_positional_substitutions(value) else ''
        if value:
            lines[name] = f'    <string name="{name}"{formatted}>{encode_android_xml_value(value)}</string>'
        else:
            lines[name] = f'    <string name="{name}"{formatted} />'

    body = '\n'.join(lines[name] for name in sorted(lines))
    return f'<?xml version="1.0" encoding="utf-8"?>\n<resources>\n{body}\n</resources>\n'


def dump_android_localization(localization: dict[int, str]) -> str:
    def escape(value: str) -> str:
        return value.replace('\\', '\\\\').replace('\n', '\\n')

    return ''.join(f'{name_hash}\t{escape(localization[name_hash])}\n' for name_hash in sorted(localization))


async def download_telegram_android_and_extract_resources(session: httpx.AsyncClient) -> None:
    await download_telegram_android_stable_dl_and_extract_resources(session)
    await download_telegram_android_beta_and_extract_resources(session)


async def download_telegram_android_stable_dl_and_extract_resources(session: httpx.AsyncClient):
    download_url = 'https://telegram.org/dl/android/apk'

    await _download_telegram_android_and_extract_resources(session, download_url, 'android-stable-dl')


async def download_telegram_android_beta_and_extract_resources(session: httpx.AsyncClient):
    download_url = 'https://telegram.org/dl/android/apk-public-beta'

    await _download_telegram_android_and_extract_resources(session, download_url, 'android-beta')


async def _download_telegram_android_and_extract_resources(
        session: httpx.AsyncClient, download_url: str, folder_name: str
):
    crawled_data_folder = os.path.join(OUTPUT_CLIENTS_FOLDER, folder_name)

    if not download_url:
        return

    logger.info(f'[{folder_name}] Downloading apktool and {download_url}')
    await asyncio.gather(
        download_file('https://bitbucket.org/iBotPeaches/apktool/downloads/apktool_2.9.0.jar', 'tool.apk', session),
        download_file(download_url, 'android.apk', session),
    )

    def cleanup():
        os.path.isdir('android') and shutil.rmtree('android')
        os.remove('tool.apk')
        os.remove('android.apk')

    process = await asyncio.create_subprocess_exec(
        'java', '-jar', 'tool.apk', 'd', '-s', '-f', 'android.apk',
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT
    )
    stdout, _ = await process.communicate()

    if process.returncode != 0:
        logger.error(f'[{folder_name}] apktool failed with code {process.returncode}: {stdout[-1000:]}')
        cleanup()
        raise RuntimeError(f'[{folder_name}] apktool failed')

    try:
        with open('android/assets/localization_en.bin', 'rb') as f:
            localization = parse_android_localization_bin(f.read())
        names = await get_android_string_names(session)

        strings_xml_path = 'android/res/values/strings.xml'
        with open(strings_xml_path, encoding='utf-8') as f:
            resources_strings_xml = f.read()
        with open(strings_xml_path, 'w', encoding='utf-8') as f:
            f.write(build_android_strings_xml(resources_strings_xml, localization, names))
        with open('android/assets/localization_en.txt', 'w', encoding='utf-8') as f:
            f.write(dump_android_localization(localization))
    except Exception:
        cleanup()
        raise

    files_to_track = [
        'res/values/strings.xml',
        'res/values/public.xml',
    ]
    await track_additional_files(files_to_track, 'android', crawled_data_folder)

    # the id rewrite would eat the first manifest line cuz of xmlns:android="..."
    files_to_track = [
        'AndroidManifest.xml',
        'assets/localization_en.txt',
    ]
    await track_additional_files(files_to_track, 'android', crawled_data_folder, replace_ids=False)

    # dexopt holds baseline profiles regenerated on every build
    not_hashed_assets = {'localization_en.bin', 'localization_en.txt', 'string_resource_ids.bin'}
    hash_of_files_to_track = [
        f'assets/{path}' for path in list_files_recursively('android/assets')
        if path not in not_hashed_assets and not path.startswith('dexopt/')
    ]
    await track_additional_files(hash_of_files_to_track, 'android', crawled_data_folder, save_hash_only=True)

    cleanup()


def parse_string_with_possible_json(input_string: str) -> dict[str, Any]:
    # chat gtp powered code:
    try:
        # Attempt to parse the entire input string as JSON
        json_object = json.loads(input_string)
    except json.JSONDecodeError:
        # Regular expression to find JSON objects within the string
        json_regex = r'{[^{}]*}'
        matches = re.findall(json_regex, input_string)

        if matches:
            # Use the first match as the extracted JSON
            json_object = json.loads(matches[0])
        else:
            raise ValueError('No JSON found within the input string.')

    return json_object


async def crawl_mini_app_wallet():
    crawled_data_folder = os.path.join(OUTPUT_MINI_APPS_FOLDER, 'wallet')

    def cleanup():
        os.path.isdir('wallet') and shutil.rmtree('wallet')

    async def _run_unwebpack_sourcemap(url: str):
        process = await asyncio.create_subprocess_exec(
            'python', 'unwebpack_sourcemap.py', '--make-directory', '--detect', url, 'wallet',
        )
        await process.communicate()

        if process.returncode != 0:
            cleanup()
            raise RuntimeError('unwebpack_sourcemap failed')

    crawled_unpacked_folder = os.path.join('wallet', 'webpack', 'wallet-react-form')

    await _run_unwebpack_sourcemap('https://walletbot.me/')

    webpack_chunks_db_path = os.path.join(crawled_unpacked_folder, 'webpack', 'runtime', 'get javascript chunk filename')
    webpack_chunks_db = parse_string_with_possible_json(open(webpack_chunks_db_path, 'r').read())
    for chunk_id, chunk_name in webpack_chunks_db.items():
        await _run_unwebpack_sourcemap(f'https://walletbot.me/static/js/{chunk_id}.{chunk_name}.js')

    files_to_track = []

    crawled_empty_0_folder = os.path.join(crawled_unpacked_folder, 'empty_0')
    crawled_src_folder = os.path.join(crawled_empty_0_folder, 'src')
    for root, folders, files in os.walk(crawled_src_folder):
        for file in files:
            files_to_track.append(os.path.join(root, file).replace(f'{crawled_empty_0_folder}/', ''))

    await track_additional_files(files_to_track, crawled_empty_0_folder, crawled_data_folder)

    cleanup()


async def collect_translations_paginated_content(url: str, session: httpx.AsyncClient) -> str:
    import cssutils
    from bs4 import BeautifulSoup

    css_parser = cssutils.CSSParser(loglevel=logging.FATAL, raiseExceptions=False)

    headers = {'X-Requested-With': 'XMLHttpRequest'}
    content = dict()

    offset = 0
    while True:
        logger.info(f'Url: {url}, offset: {offset}')
        data = {'offset': offset, 'more': 1}

        try:
            response = await session.post(
                f'{PROTOCOL}{url}', data=data, headers=headers, follow_redirects=False, timeout=TIMEOUT
            )
        except RETRYABLE_HTTPX_ERRORS as e:
            logger.warning(f'{e.__class__.__name__} ({e}). Retrying {url}; offset {offset}')
            continue

        if response.status_code != 200:
            logger.debug(f'Resend cuz {response.status_code}')
            continue

        res_json = response.json()
        if not res_json.get('more_html'):
            break

        more_html = re.sub(TRANSLATE_SUGGESTION_REGEX, '', res_json['more_html'])

        soup = BeautifulSoup(more_html, 'html.parser')
        tr_items = soup.find_all('div', {'class': 'tr-key-row-wrap'})
        for tr_item in tr_items:
            tr_key_el = tr_item.find('div', {'class': 'tr-value-key'})
            assert tr_key_el is not None  # let it crash: no partial commits, see shrink guard
            tr_key = tr_key_el.text

            tr_key_row = tr_item.find('div', {'class': 'tr-key-row'})
            assert tr_key_row is not None
            tr_url = tr_key_row['data-href']
            tr_url = f'https://translations.telegram.org{tr_url}'

            tr_photo = tr_item.find('a', {'class': 'tr-value-photo'})
            if tr_photo:
                tr_photo = css_parser.parseStyle(tr_photo['style']).backgroundImage[5:-2]

            tr_has_binding = tr_item.find('span', {'class': 'has-binding binding'})
            tr_has_binding = tr_has_binding is not None

            tr_values = tr_item.find_all('span', {'class': 'value'})
            tr_value_singular, *tr_value_plural = [tr_value.decode_contents() for tr_value in tr_values]
            tr_values = {'singular': tr_value_singular}
            if tr_value_plural:
                tr_values['plural'] = tr_value_plural[0]

            content[tr_key] = {
                'url': tr_url,
                'photo_url': tr_photo,
                'has_binding': tr_has_binding,
                'values': tr_values,
            }

        offset += 200

    content = dict(sorted(content.items()))
    return json.dumps(content, indent=4, ensure_ascii=False)


async def track_mtproto_methods():
    #####################
    # PATH BROKEN PYROGRAM
    import importlib.util
    from pathlib import Path
    pyrogram_spec = importlib.util.find_spec('pyrogram')
    assert pyrogram_spec is not None and pyrogram_spec.origin is not None
    pyrogram_path = Path(pyrogram_spec.origin).parent
    broken_class_path = os.path.join(pyrogram_path, 'raw', 'types', 'story_fwd_header.py')
    with open(broken_class_path, 'w', encoding='UTF-8') as f:
        # I rly don't want to fix bug in pyrogram about using reserved words as argument names
        f.write('class StoryFwdHeader: ...')
    #####################

    from pyrogram import Client

    kw: dict[str, Any] = {
        'api_id': int(os.environ['TELEGRAM_API_ID']),
        'api_hash': os.environ['TELEGRAM_API_HASH'],
        'app_version': '@tgcrawl',
        'in_memory': True
    }

    test_dc = 2
    test_phone_prefix = '99966'
    test_phone_suffix = os.environ.get('TELEGRAM_TEST_PHONE_SUFFIX', random.randint(1000, 9999))
    test_phone_number = f'{test_phone_prefix}{test_dc}{test_phone_suffix}'
    test_phone_code = str(test_dc) * 5

    app_test = Client('crawler_test', phone_number=test_phone_number, phone_code=test_phone_code, test_mode=True, **kw)
    app = Client('crawler', session_string=os.environ['TELEGRAM_SESSION'], **kw)

    await asyncio.gather(app_test.start(), app.start())
    await asyncio.gather(_fetch_and_track_mtproto(app, ''), _fetch_and_track_mtproto(app_test, 'test'))


async def _fetch_and_track_mtproto(app, output_dir):
    from pyrogram.raw import functions
    from pyrogram.raw.types import InputStickerSetShortName

    configs = {
        'GetConfig': await app.invoke(functions.help.GetConfig()),
        'GetCdnConfig': await app.invoke(functions.help.GetCdnConfig()),
        # 'GetInviteText': await app.invoke(functions.help.GetInviteText()),
        # 'GetSupport': await app.invoke(functions.help.GetSupport()),
        # 'GetSupportName': await app.invoke(functions.help.GetSupportName()),
        # 'GetPassportConfig': await app.invoke(functions.help.GetPassportConfig(hash=0)),
        'GetCountriesList': await app.invoke(functions.help.GetCountriesList(lang_code='en', hash=0)),
        'GetAppConfig': await app.invoke(functions.help.GetAppConfig(hash=0)),
        # 'GetAppUpdate': await app.invoke(functions.help.GetAppUpdate(source='')),
        # 'AnimatedEmoji': await app.invoke(
        #     functions.messages.GetStickerSet(stickerset=InputStickerSetAnimatedEmoji(), hash=0)
        # ),
        'GetAvailableReactions': await app.invoke(functions.messages.GetAvailableReactions(hash=0)),
        'GetPremiumPromo': await app.invoke(functions.help.GetPremiumPromo()),
    }

    sticker_set_short_names = {
        'EmojiAnimations',
        'EmojiAroundAnimations',
        'EmojiShortAnimations',
        'EmojiAppearAnimations',
        'EmojiCenterAnimations',
        'AnimatedEmojies',
        'EmojiGenericAnimations',
    }

    if app.test_mode:
        sticker_set_short_names.add('PremiumGifts')
        sticker_set_short_names.add('StatusEmojiWhite')
    else:
        sticker_set_short_names.add('UtyaDuckFull')
        sticker_set_short_names.add('GiftsPremium')
        sticker_set_short_names.add('StatusPack')
        sticker_set_short_names.add('RestrictedEmoji')

    for short_name in sticker_set_short_names:
        sticker_set = await app.invoke(functions.messages.GetStickerSet(
            stickerset=InputStickerSetShortName(short_name=short_name), hash=0  # pyright: ignore[reportArgumentType]
        ))
        configs[f'sticker_set/{short_name}'] = sticker_set

    bots_usernames_to_track = {'BotFather', 'DurgerKingBot', 'asmico_attach_bot'}
    if app.test_mode:
        bots_usernames_to_track.add('izpremiumbot')
    else:
        bots_usernames_to_track.add('PremiumBot')

    bots_usernames_to_track.clear()
    for bot_username in bots_usernames_to_track:
        bot_peer = await app.resolve_peer(bot_username)
        bot_full = (await app.invoke(functions.users.GetFullUser(id=bot_peer)))
        configs[f'bot/{bot_username}'] = f'{{"full_user": {str(bot_full.full_user)}, "users": {str(bot_full.users)}}}'

    peers_to_track = set()
    if not app.test_mode:
        peers_to_track.add('invoice')
        peers_to_track.add('premium')

    peers_to_track.clear()
    for peer_id in peers_to_track:
        peer = await app.resolve_peer(peer_id)
        configs[f'peer/{peer_id}'] = peer

    configs['GetPremiumPromo'].users = []
    configs['GetPremiumPromo'].status_text = 'crawler'
    configs['GetPremiumPromo'].status_entities = []
    configs['GetPremiumPromo'].period_options = []

    configs['GetAppConfig'].hash = 'crawler'

    keys_to_hide = {'access_hash', 'autologin_token', 'file_reference', 'file_reference_base64', 'pending_suggestions'}
    if app.test_mode:
        keys_to_hide.add('dialog_filters_tooltip')

    def rem_rec(config):
        if not isinstance(config, dict):
            return

        for key, value in config.items():
            if isinstance(value, dict):
                rem_rec(value)
            elif isinstance(value, list):
                for item in value:
                    rem_rec(item)
            elif key == 'key' and value in keys_to_hide:
                config['value']['value'] = 'crawler'
            elif key in keys_to_hide:
                config[key] = 'crawler'

    methods_to_filter = {'GetAppConfig', 'GetAvailableReactions', 'GetPremiumPromo'}
    sticker_sets_to_filter = {f'sticker_set/{name}' for name in sticker_set_short_names}
    bots_to_filter = {f'bot/{name}' for name in bots_usernames_to_track}
    peers_to_filter = {f'peer/{name}' for name in peers_to_track}

    combined_filter = methods_to_filter | sticker_sets_to_filter | bots_to_filter | peers_to_filter
    for config_name in combined_filter:
        configs[config_name] = json.loads(str(configs[config_name]))
        rem_rec(configs[config_name])
        configs[config_name] = json.dumps(configs[config_name], ensure_ascii=False, indent=4)

    configs['GetConfig'].date = 0
    configs['GetConfig'].expires = 0
    configs['GetConfig'].autologin_token = 'crawler'
    configs['GetConfig'].dc_options = []

    for file, content in configs.items():
        filename = os.path.join(OUTPUT_MTPROTO_FOLDER, output_dir, f'{file}.json')
        os.makedirs(os.path.dirname(filename), exist_ok=True)
        async with aiofiles.open(filename, 'w', encoding='utf-8') as w_file:
            await w_file.write(str(content))

    await app.stop()


def is_hashable_only_content_type(content_type) -> bool:
    hashable_only_content_types = (
        'png',
        'jpeg',
        'x-icon',
        'gif',
        'mp4',
        'webm',
        'zip',
        'stream',
    )

    for hashable_only_content_type in hashable_only_content_types:
        if hashable_only_content_type in content_type:
            return True

    return False


class RetryError(Exception):
    def __init__(self, message: str, new_url: Optional[str] = None):
        super().__init__(message)
        self.new_url = new_url


async def crawl(url: str, session: httpx.AsyncClient, output_dir: str):
    while True:
        try:
            await _crawl(url, session, output_dir)
        except (RetryError, *RETRYABLE_HTTPX_ERRORS) as e:
            if isinstance(e, RetryError) and e.new_url is not None:
                url = e.new_url
            logger.warning(f'{e.__class__.__name__} ({e}). Retrying {url}')
        else:
            break


SLASH_RETRY_ATTEMPTED = set()


async def _crawl(url: str, session: httpx.AsyncClient, output_dir: str):
    truncated_url = (url[:100] + '...') if len(url) > 100 else url

    logger.debug(f'Process {truncated_url}')
    response = await session.get(f'{PROTOCOL}{url}', follow_redirects=False, timeout=TIMEOUT, headers=HEADERS)
    code = response.status_code
    if 499 < code < 600:
        msg = f'Error 5XX. Retrying {truncated_url}'
        logger.warning(msg)
        raise RetryError(msg)

    if code not in {200, 304} and url not in CRAWL_STATUS_CODE_EXCLUSIONS:
        if code in {301, 302, 404}:
            base_url = url.rstrip('/')
            if base_url not in SLASH_RETRY_ATTEMPTED:
                if url.endswith('/'):
                    flipped_url = base_url
                    logger.warning(f'{code} slash removal retry for {truncated_url}')
                else:
                    flipped_url = f'{url}/'
                    logger.warning(f'{code} slash addition retry for {truncated_url}')

                SLASH_RETRY_ATTEMPTED.add(base_url)
                raise RetryError(f'{code} slash retry for {truncated_url}', new_url=flipped_url)

        content = response.text
        clean_content = content.replace('\n', ' ').replace('\r', ' ')
        truncated_content = (clean_content[:200] + '...') if len(clean_content) > 200 else clean_content
        logger.warning(f'Skip [{code}] {truncated_url}: {truncated_content}')

        return

    # bypass external slashes and so on
    url_parts = [p for p in url.split('/') if p not in ILLEGAL_PATH_CHARS]

    # aiohttp's response.content_type defaulted to octet-stream when the header is missing;
    # keep that cuz missing type must stay hashable-only ('stream' matches it)
    content_type = response.headers.get('content-type', 'application/octet-stream').split(';')[0].strip()

    # handle pure domains and html pages without ext in url as html do enable syntax highlighting
    page_type, _ = mimetypes.guess_type(url)

    ext = ''
    if page_type:
        ext = mimetypes.guess_extension(page_type) or ''
        if ext != '' and url.endswith(ext):
            ext = ''

    if url.endswith('.tl'):
        page_type = 'text/plain'

    if page_type is None or len(url_parts) == 1:
        ext = '.html'
        content_type = 'text/html'

    if re.search(TRANSLATIONS_EN_CATEGORY_URL_REGEX, url) or 'td.telegram.org/current' in url:
        ext = '.json'
        content_type = 'application/json'

    is_hashable_only = is_hashable_only_content_type(content_type)
    # amazing dirt for media files like
    # telegram.org/file/811140591/1/q7zZHjgES6s/9d121a89ffb0015837
    # with response content type HTML instead of image.
    # shame on you.
    # sometimes it returns a correct type.
    # noice load balancing
    is_sucking_file = '/file/' in url and 'text' in content_type

    # I don't add ext by content type for images, and so on cuz TG servers suck.
    # Some servers do not return a correct content type.
    # Some servers do...
    if is_hashable_only or is_sucking_file:
        ext = '.sha256'

    path_parts = [ILLEGAL_FILENAME_REGEX.sub(lambda m: f'%{ord(m[0]):02X}', p) for p in url_parts]
    filename = os.path.join(output_dir, *path_parts) + ext
    os.makedirs(os.path.dirname(filename), exist_ok=True)

    if is_sucking_file or is_hashable_only:
        content = response.content
        async with aiofiles.open(filename, 'w', encoding='utf-8') as f:
            await f.write(get_hash(content))
        return

    try:
        content = response.content.decode('UTF-8')
    except UnicodeDecodeError as e:
        raise RetryError(f'UnicodeDecodeError ({e.reason}) for {truncated_url}')
    if re.search(TRANSLATIONS_EN_CATEGORY_URL_REGEX, url):
        content = await collect_translations_paginated_content(url, session)

    content = re.sub(PAGE_GENERATION_TIME_REGEX, '', content)
    content = re.sub(PAGE_API_HASH_REGEX, PAGE_API_HASH_TEMPLATE, content)
    content = re.sub(PASSPORT_SSID_REGEX, PASSPORT_SSID_TEMPLATE, content)
    content = re.sub(NONCE_REGEX, NONCE_TEMPLATE, content)
    content = re.sub(JS_API_HASH_REGEX, JS_TOKEN_TEMPLATE, content, flags=re.IGNORECASE)
    content = re.sub(JS_NONCE_REGEX, JS_TOKEN_TEMPLATE, content)
    content = re.sub(PROXY_CONFIG_SUB_NET_REGEX, PROXY_CONFIG_SUB_NET_TEMPLATE, content)
    content = re.sub(SPARKLE_SIG_REGEX, SPARKLE_SIG_TEMPLATE, content)
    content = re.sub(SPARKLE_SE_REGEX, SPARKLE_SE_TEMPLATE, content)
    content = re.sub(TON_RATE_REGEX, TON_RATE_TEMPLATE, content)
    content = re.sub(APK_BETA_TOKEN_REGEX, APK_BETA_TOKEN_TEMPLATE, content)
    content = re.sub(TURNSTILE_CDATA_REGEX, TURNSTILE_CDATA_TEMPLATE, content)

    # there is a problem with the files with the same name (in the same path) but different case
    # the content is random because of the async
    # there is only one page with this problem, for now:
    # - corefork.telegram.org/constructor/Updates
    # - corefork.telegram.org/constructor/updates
    async with aiofiles.open(filename, 'w', encoding='utf-8') as f:
        logger.debug(f'Write to {filename}')
        await f.write(content)


async def _crawl_web(session: httpx.AsyncClient, input_filename: str, output_folder: str):
    with open(input_filename, 'r') as f:
        tracked_urls = set([line.replace('\n', '') for line in f.readlines()])

    semaphore = asyncio.Semaphore(CRAWL_CONCURRENCY)

    async def _bounded_crawl(url: str):
        async with semaphore:
            await crawl(url, session, output_folder)

    await asyncio.gather(*[_bounded_crawl(url) for url in tracked_urls])


async def crawl_web(session: httpx.AsyncClient):
    await _crawl_web(session, INPUT_FILENAME, OUTPUT_SITES_FOLDER)


async def crawl_web_res(session: httpx.AsyncClient):
    await _crawl_web(session, INPUT_RES_FILENAME, OUTPUT_RESOURCES_FOLDER)


async def _collect_and_track_all_translation_keys():
    translations = dict()

    start_folder = 'en/'
    file_format = '.json'
    output_filename = 'translation_keys.json'

    for root, folder, files in os.walk(OUTPUT_TRANSLATIONS_FOLDER):
        for file in files:
            if not file.endswith(file_format) or file == output_filename:
                continue

            async with aiofiles.open(os.path.join(root, file), encoding='utf-8') as f:
                content = json.loads(await f.read())

                client = root[root.index(start_folder) + len(start_folder):]
                if client not in translations:
                    translations[client] = list()

                translations[client].extend(content.keys())

    for client in translations.keys():
        translations[client] = sorted(translations[client])

    translations = dict(sorted(translations.items()))

    async with aiofiles.open(os.path.join(OUTPUT_TRANSLATIONS_FOLDER, output_filename), 'w', encoding='utf-8') as f:
        await f.write(json.dumps(translations, indent=4))


async def crawl_web_tr(session: httpx.AsyncClient):
    await _crawl_web(session, INPUT_TR_FILENAME, OUTPUT_TRANSLATIONS_FOLDER)
    await _collect_and_track_all_translation_keys()


async def start(mode: str):
    # same verify/retries as the link collector; retries cover connect errors only,
    # read/protocol errors are retried by the callers via RETRYABLE_HTTPX_ERRORS
    transport = httpx.AsyncHTTPTransport(
        verify=False, retries=3, limits=TRANSPORT_LIMITS, local_address=TRANSPORT_LOCAL_ADDRESS
    )

    async with httpx.AsyncClient(
            transport=transport, trust_env=True, timeout=TIMEOUT, follow_redirects=True
    ) as session:
        mode == 'all' and await asyncio.gather(
            crawl_web(session),
            crawl_web_res(session),
            crawl_web_tr(session),
            track_mtproto_methods(),
            download_telegram_android_beta_and_extract_resources(session),
            download_telegram_macos_beta_and_extract_resources(session),
            download_telegram_ios_beta_and_extract_resources(session),
            crawl_mini_app_wallet(),
        )
        mode == 'web' and await asyncio.gather(
            crawl_web(session),
        )
        mode == 'web_res' and await asyncio.gather(
            crawl_web_res(session),
        )
        mode == 'web_tr' and await asyncio.gather(
            crawl_web_tr(session),
        )
        mode == 'server' and await asyncio.gather(
            track_mtproto_methods(),
        )
        mode == 'client' and await asyncio.gather(
            download_telegram_android_and_extract_resources(session),
            download_telegram_macos_beta_and_extract_resources(session),
            download_telegram_ios_beta_and_extract_resources(session),
        )
        mode == 'mini_app' and await asyncio.gather(
            crawl_mini_app_wallet(),
        )


if __name__ == '__main__':
    run_mode = 'all'
    if 'MODE' in os.environ:
        run_mode = os.environ['MODE']

    start_time = time()
    logger.info('Start crawling content of tracked urls...')
    uvloop.run(start(run_mode))
    logger.info(f'Stop crawling content in mode {run_mode}. {time() - start_time} sec.')
