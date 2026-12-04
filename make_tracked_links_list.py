import asyncio
import logging
import os
import re
import sys
from functools import cache
from html import unescape
from time import time
from typing import Set, List, Union
from urllib.parse import unquote

import httpx
import uvloop


PROTOCOL = 'https://'
BASE_URL = 'telegram.org'
# it's necessary to help crawler to find more links
HIDDEN_URLS = {
    'blogfork.telegram.org',

    'corefork.telegram.org',
    'corefork.telegram.org/getProxyConfig',

    'telegram.org/privacy/gmailbot',
    'telegram.org/tos/mini-apps',
    'telegram.org/tos/p2pl',
    'telegram.org/tour',
    'telegram.org/evolution',
    'telegram.org/tos/bots',
    'telegram.org/tos/business',

    'desktop.telegram.org/changelog',
    'td.telegram.org/current',
    'td.telegram.org/current2',
    'td.telegram.org/current4',
    'td.telegram.org/current5',    # tdx
    'td.telegram.org/current6',

    'osx.telegram.org/updates/versions.xml',    # stable
    'mac-updates.telegram.org/beta/versions.xml',

    'telegram.org/dl/android/apk-public-beta.json',

    'instantview.telegram.org/rules',

    'core.telegram.org/resources/cidr.txt',
    'core.telegram.org/apple_privacy',
    'core.telegram.org/getProxyConfig',

    'core.telegram.org/video_stickers',
    'core.telegram.org/stickers',

    'promote.telegram.org',
    'contest.com',

    # web apps beta
    'comments.app/test_webview',    # old
    'webappcontent.telegram.org/demo',  # new
    'webappcontent.telegram.org/cafe',  # demo 2
    'webappinternal.telegram.org/botfather',
    'webappinternal.telegram.org/stickers',
    # 'a-webappcontent.stel.com/demo',
    # 'a-webappcontent.stel.com/cafe',

    # 'fragment.com/about',
    # 'fragment.com/privacy',
    # 'fragment.com/terms',
    # 'fragment.com/css/auction.css',   # a lot of CDN issues which TG can't fix
    # 'fragment.com/js/auction.js',  # a lot of CDN issues which TG can't fix
}
ADDITIONAL_URLS = {
    'raw.githubusercontent.com/telegramdesktop/tdesktop/dev/Telegram/SourceFiles/mtproto/scheme/mtproto.tl',
    'raw.githubusercontent.com/telegramdesktop/tdesktop/dev/Telegram/SourceFiles/mtproto/scheme/api.tl',
    'raw.githubusercontent.com/tdlib/td/master/td/generate/scheme/telegram_api.tl',
    'raw.githubusercontent.com/tdlib/td/master/td/generate/scheme/secret_api.tl',
    'raw.githubusercontent.com/tdlib/td/master/td/generate/scheme/td_api.tl',
}
BASE_URL_REGEX = r'telegram.org'

CRAWL_GLOBAL_RULES = {
    'allow': set(),
    'deny': {
        r'.org/auth$',
        r'\.md\.',
    },
}
# disable crawling sub links for specific domains and url patterns
CRAWL_RULES = {
    # every rule is regex
    # empty string means match any url
    # allow rules with higher priority than deny
    'translations.telegram.org': {
        'allow': {
            r'^[^/]*$',  # root
            r'org/[^/]*$',  # 1 lvl sub
            r'/css/[a-z-_.]+$',  # css files
            r'/en/[a-z_]+$',  # 1 lvl after /en/
            r'/en/(?!recent)[a-z_]+/[a-z_]+$',  # 2 lvl after /en/. for example, /en/ios/unsorted except /en/recent
        },
        'deny': {
            '',  # all
        }
    },
    'osx.telegram.org': {
      'deny': {
          'updates/Telegram'
      }
    },
    'bugs.telegram.org': {  # crawl first page of cards sorted by rating
        'deny': {
            # r'/c/[0-9]+/[0-9]+',  # disable comments
            '',
        },
    },
    'instantview.telegram.org': {
        'deny': {
            r'templates/.+',
            'samples/',
            'contest',
        },
    },
    'core.telegram.org': {
        'deny': {
            'bots/payments',
            'tdlib/docs/classtd',
            'validatedRequestedInfo',
            'constructor/Updates',
        },
    },
    'corefork.telegram.org': {
        'deny': {
            'bots/payments',
            'tdlib/docs/classtd',
            'constructor/Updates',
        },
    },
    'blogfork.telegram.org': {
        'deny': {
            'bots/payments',
            'tdlib/docs/classtd',
            'validatedRequestedInfo',
            'constructor/Updates',
        },
    },
    'telegram.org': {
        'deny': {
            r'apps$',
            r'img/emoji/.+',
            r'img/StickerExample.psd$',
            r'/privacy$',  # geolocation depended
            r'/tos$',  # geolocation depended
            r'/moderation$',  # dynamic graphs
            r'/safety$',  # dynamic graphs
            r'/dsa-report$',  # EU only
            r'/tos/eu-dsa/transparency-2025$',  # EU only
            r'/tos/eu/transparency-tco$',  # EU only
        },
    },
    'webz.telegram.org': {
        'deny': {
            '',
        },
    },
    'webk.telegram.org': {
        'deny': {
            '',
        },
    },
}
CRAWL_STATUS_CODE_EXCLUSIONS = {
    'webappinternal.telegram.org/botfather',
    'webappinternal.telegram.org/stickers',
}

DIRECT_LINK_REGEX = r'([-a-zA-Z0-9@:%._\+~#]{0,249}' + BASE_URL_REGEX + r')'
ABSOLUTE_LINK_REGEX = (
    r'([-a-zA-Z0-9@:%._\+~#]{0,248}' + BASE_URL_REGEX + r'\b(?:(?:[/?#&]|%2[36Ff]|%3[Ff])[-a-zA-Z0-9@:%_\+.~#?&//=]*(?<![.:]))?)'
)
RELATIVE_LINK_REGEX = r'\/(?!\/)([-a-zA-Z0-9\/@:%._\+~#]{0,249})'
RELATIVE_JS_SCRIPTS_REGEX = r'["\'](.*\.js)["\'\?]'

DOM_ATTRS = ['href', 'src']

OUTPUT_FILENAME = os.environ.get('OUTPUT_FILENAME', 'tracked_links.txt')
OUTPUT_RESOURCES_FILENAME = os.environ.get('OUTPUT_RESOURCES_FILENAME', 'tracked_res_links.txt')
OUTPUT_TRANSLATIONS_FILENAME = os.environ.get('OUTPUT_TRANSLATIONS_FILENAME', 'tracked_tr_links.txt')

# in CI the output filenames differ from the committed ones, so the baseline to diff against is separate
BASELINE_FILENAME = os.environ.get('BASELINE_FILENAME', 'tracked_links.txt')
BASELINE_RESOURCES_FILENAME = os.environ.get('BASELINE_RESOURCES_FILENAME', 'tracked_res_links.txt')
BASELINE_TRANSLATIONS_FILENAME = os.environ.get('BASELINE_TRANSLATIONS_FILENAME', 'tracked_tr_links.txt')

ALLOWED_SHRINK_RATIO = float(os.environ.get('ALLOWED_SHRINK_RATIO', '0.95'))
ALLOWED_SHRINK_MIN_COUNT = 10   # ignore small shrinks on small files
ALLOWED_DELETED_MAX_COUNT = int(os.environ.get('ALLOWED_DELETED_MAX_COUNT', '100'))

STEL_DEV_LAYER = 290

TIMEOUT_CONFIGS = [
    # Fast timeout for most requests
    {'total': 30, 'connect': 30, 'sock_connect': 30, 'sock_read': 30},
    # Medium timeout for slower responses  
    {'total': 60, 'connect': 60, 'sock_connect': 30, 'sock_read': 60},
    # High timeout for problematic URLs
    {'total': 120, 'connect': 90, 'sock_connect': 30, 'sock_read': 90}
]

logging.basicConfig(format='%(asctime)s  %(levelname)s - %(message)s', level=logging.INFO)
logging.getLogger('httpx').setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

VISITED_LINKS = set()
LINKS_TO_TRACK = set()
LINKS_TO_TRANSLATIONS = set()
LINKS_TO_TRACKABLE_RESOURCES = set()

URL_RETRY_COUNT = {}
RETRY_LOCK = asyncio.Lock()

# Track base URLs that have had their trailing slash state flipped for retry logic
SLASH_RETRY_ATTEMPTED = set()
SLASH_RETRY_LOCK = asyncio.Lock()

VISITED_LINKS_LOCK = asyncio.Lock()
TRACKING_SETS_LOCK = asyncio.Lock()

WORKERS_COUNT = 50
WORKERS_TASK_QUEUE = asyncio.Queue()
UNEXPECTED_ERRORS: List[str] = []


@cache
def should_exclude(url: str) -> bool:
    direct_link = re.findall(DIRECT_LINK_REGEX, url)[0]
    domain_rules = CRAWL_RULES.get(direct_link)
    if not domain_rules:
        domain_rules = CRAWL_GLOBAL_RULES

    allow_rules = domain_rules.get('allow', set()) | CRAWL_GLOBAL_RULES.get('allow', set())
    deny_rules = domain_rules.get('deny', set()) | CRAWL_GLOBAL_RULES.get('deny', set())

    exclude = False

    for regex in deny_rules:
        if re.search(regex, url):
            exclude = True
            break

    for regex in allow_rules:
        if re.search(regex, url):
            exclude = False
            break

    if exclude:
        logger.debug('Exclude %s by rules', url)

    return exclude


def find_absolute_links(html: str) -> Set[str]:
    absolute_links = set(re.findall(ABSOLUTE_LINK_REGEX, html))

    return {link for link in cleanup_links(absolute_links) if not should_exclude(link)}


def find_relative_links(html: str, cur_link: str) -> Set[str]:
    matches = re.findall(DIRECT_LINK_REGEX, cur_link)
    if not matches:
        return set()

    direct_cur_link = re.findall(DIRECT_LINK_REGEX, cur_link)[0]
    # optimization. when we want to exclude domain
    if should_exclude(cur_link):
        return set()

    relative_links = set()
    for attr in DOM_ATTRS:
        regex = f'{attr}="{RELATIVE_LINK_REGEX}'
        links = re.findall(regex, html)

        for link in cleanup_links(links):
            url = f'{direct_cur_link}/{link}'
            if not should_exclude(url):
                relative_links.add(url)

    return relative_links


def find_relative_scripts(code: str, cur_link: str) -> Set[str]:
    matches = re.findall(DIRECT_LINK_REGEX, cur_link)
    if not matches:
        return set()

    direct_cur_link = re.findall(DIRECT_LINK_REGEX, cur_link)[0]

    relative_links = set()
    links = re.findall(RELATIVE_JS_SCRIPTS_REGEX, code)

    def join_paths(part1: str, part2: str) -> str:
        part1 = part1.rstrip('/')
        part2 = part2.lstrip('/')
        return f'{part1}/{part2}'

    for link in cleanup_links(links):
        # dirty magic for specific cases
        if '/' in link:    # path to file from the root
            url = join_paths(direct_cur_link, link)
        else:   # it is a relative link from the current folder. not from the root
            current_folder_link, *_ = cur_link.rsplit('/', 1)
            url = join_paths(current_folder_link, link)

        if not should_exclude(url):
            relative_links.add(url)

    return relative_links


def cleanup_links(links: Union[List[str], Set[str]]) -> Set[str]:
    cleaned_links = set()
    for tmp_link in links:
        # normalize link
        link = unquote(tmp_link)
        link = unescape(link)
        link = link.replace('www.', '')
        link = link.replace('http://', '').replace('https://', '')
        link = link.replace('//', '/')  # not a universal solution
        link = link.replace('"', '')  # regex fix hack

        # skip anchor links
        if '#' in link:
            continue

        # remove get params from link
        if '?' in link:
            link = ''.join(link.split('?')[:-1])

        # remove get params from link
        if '&' in link:
            link = ''.join(link.split('&')[:-1])

        # skip mailto:
        link_parts = link.split('.')
        if '@' in link_parts[0]:
            continue

        # fix wildcard
        if link.startswith('.'):
            link = link[1:]

        if link.endswith('/'):
            link = link[:-1]

        cleaned_links.add(link)

    return cleaned_links


def _is_x_content_type(content_types_set: Set[str], content_type) -> bool:
    for match_content_type in content_types_set:
        if match_content_type in content_type:
            return True

    return False


def is_translation_url(url: str) -> bool:
    return 'translations.telegram.org' in url


def is_textable_content_type(content_type: str) -> bool:
    textable_content_type = {
        'plain',
        'css',
        'json',
        'text',
        'javascript',
    }

    return _is_x_content_type(textable_content_type, content_type)


def is_trackable_content_type(content_type) -> bool:
    trackable_content_types = {
        'svg',
        'png',
        'jpeg',
        'x-icon',
        'gif',
        'mp4',
        'webm',
        'application/octet-stream',    # td updates
        'application/zip',
    }

    return _is_x_content_type(trackable_content_types, content_type)


class ServerSideError(Exception):
    pass


async def crawl_worker(client: httpx.AsyncClient):
    # workers live until cancelled by start(). this keeps the full pool alive for the tail
    # of the crawl instead of workers dying off while one slow request holds new sub links
    while True:
        url = await WORKERS_TASK_QUEUE.get()

        try:
            async with RETRY_LOCK:
                retry_count = URL_RETRY_COUNT.get(url, 0)
            
            timeout_index = min(retry_count, len(TIMEOUT_CONFIGS) - 1)
            timeout_config = TIMEOUT_CONFIGS[timeout_index]

            await _crawl(url, client, timeout_config)

            async with RETRY_LOCK:
                if url in URL_RETRY_COUNT:
                    del URL_RETRY_COUNT[url]

            WORKERS_TASK_QUEUE.task_done()
        except (ServerSideError, httpx.ProtocolError, httpx.TimeoutException, httpx.NetworkError) as e:
            exc_name = e.__class__.__name__
            exc_msg = str(e) if str(e) else 'No message'

            async with RETRY_LOCK:
                retry_count = URL_RETRY_COUNT.get(url, 0)
                URL_RETRY_COUNT[url] = retry_count + 1

            next_timeout_index = min(retry_count + 1, len(TIMEOUT_CONFIGS) - 1)
            next_timeout_config = TIMEOUT_CONFIGS[next_timeout_index]

            logger.warning(f'Crawl error {exc_name}: {exc_msg}. Retrying {url} with {next_timeout_config["total"]}s total timeout')

            async with VISITED_LINKS_LOCK:
                VISITED_LINKS.discard(url)

            await WORKERS_TASK_QUEUE.put(url)
            WORKERS_TASK_QUEUE.task_done()
        except Exception:
            logger.exception(f'Unexpected error while crawling {url}')
            UNEXPECTED_ERRORS.append(url)
            WORKERS_TASK_QUEUE.task_done()


async def _crawl(url: str, client: httpx.AsyncClient, timeout_config: dict[str, int] | None = None):
    truncated_url = (url[:100] + '...') if len(url) > 100 else url

    async with VISITED_LINKS_LOCK:
        if url in VISITED_LINKS:
            return
        VISITED_LINKS.add(url)

    if timeout_config is None:
        timeout_config = TIMEOUT_CONFIGS[0]  # Use default (fast) timeout

    timeout = httpx.Timeout(
        timeout= timeout_config['total'],
        connect=timeout_config['connect'],
        read=timeout_config['sock_read'],
        write=None,
        pool=None
    )
    logger.debug('[%s] Process %s (total timeout: %ds)', len(VISITED_LINKS), truncated_url, timeout_config['total'])
    # streamed cuz binary resources are tracked by content type alone
    async with client.stream('GET', f'{PROTOCOL}{url}', timeout=timeout) as response:
        await _handle_response(url, truncated_url, response)


async def _handle_response(url: str, truncated_url: str, response: httpx.Response):
    code = response.status_code

    if 499 < code < 600:
        async with VISITED_LINKS_LOCK:
            VISITED_LINKS.remove(url)
        logger.warning(f'Error 5XX. Retrying {url}')
        raise ServerSideError()

    if code not in {200, 304} and url not in CRAWL_STATUS_CODE_EXCLUSIONS:
        # Handle redirect and not found errors with retry logic: flip trailing slash state
        if code in {301, 302, 404}:
            async with SLASH_RETRY_LOCK:
                base_url = url.rstrip('/')
                if base_url not in SLASH_RETRY_ATTEMPTED:
                    if url.endswith('/'):
                        flipped_url = base_url
                        logger.warning(f'{code} slash removal retry for {truncated_url}')
                    else:
                        flipped_url = f'{url}/'
                        logger.warning(f'{code} slash addition retry for {truncated_url}')

                    SLASH_RETRY_ATTEMPTED.add(base_url)
                    await WORKERS_TASK_QUEUE.put(flipped_url)
                    return
                else:
                    logger.warning(f'Skip [{code}] {truncated_url}: already tried flipping slash state for {base_url}')
                    return

        await response.aread()
        clean_content = response.text.replace('\n', ' ').replace('\r', ' ')
        truncated_content = (clean_content[:200] + '...') if len(clean_content) > 200 else clean_content
        logger.warning(f'Skip [{code}] {truncated_url}: {truncated_content}')

        return

    content_type = response.headers.get('content-type', '')
    if is_textable_content_type(content_type):
        raw_content = await response.aread()

        try:
            content = raw_content.decode('utf-8')
        except UnicodeDecodeError:
            if raw_content.startswith(b'GIF'):
                async with TRACKING_SETS_LOCK:
                    LINKS_TO_TRACKABLE_RESOURCES.add(url)
                    logger.debug('Add %s to LINKS_TO_TRACKABLE_RESOURCES (raw GIF content)', url)
                return
            else:
                logger.warning(f'Codec can\'t decode bytes. So it was a tgs file or response with broken content type {url}')
                return

        async with TRACKING_SETS_LOCK:
            if is_translation_url(url):
                LINKS_TO_TRANSLATIONS.add(url)
                logger.debug('Add %s to LINKS_TO_TRANSLATIONS', url)
            else:
                LINKS_TO_TRACK.add(url)
                logger.debug('Add %s to LINKS_TO_TRACK', url)

        absolute_links = find_absolute_links(content)

        relative_links_finder = find_relative_links
        if 'javascript' in content_type:
            relative_links_finder = find_relative_scripts

        relative_links = relative_links_finder(content, url)

        sub_links = absolute_links | relative_links
        for sub_url in sub_links:
            async with VISITED_LINKS_LOCK:
                if sub_url not in VISITED_LINKS:
                    await WORKERS_TASK_QUEUE.put(sub_url)
    elif is_trackable_content_type(content_type):
        async with TRACKING_SETS_LOCK:
            LINKS_TO_TRACKABLE_RESOURCES.add(url)
            logger.debug('Add %s to LINKS_TO_TRACKABLE_RESOURCES', url)
    else:
        # for example, zip with update of macOS client
        logger.warning(f'Unhandled type: {content_type} from {url}')


async def start(url_list: Set[str]):
    for url in url_list:
        await WORKERS_TASK_QUEUE.put(url)

    transport = httpx.AsyncHTTPTransport(verify=False, retries=3)
    async with httpx.AsyncClient(transport=transport) as client:
        workers = [asyncio.create_task(crawl_worker(client)) for _ in range(WORKERS_COUNT)]

        # retries put urls back before task_done, so join() returns only when everything is crawled
        await WORKERS_TASK_QUEUE.join()

        for worker in workers:
            worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)


def unified_links(links_set: Set[str]) -> Set[str]:
    return {link.rstrip('/') for link in links_set}


if __name__ == '__main__':
    HIDDEN_URLS.add(BASE_URL)
    LINKS_TO_TRACK.update(ADDITIONAL_URLS)

    logger.info('Start crawling links...')
    start_time = time()
    uvloop.run(start(HIDDEN_URLS))
    logger.info(f'Stop crawling links. {time() - start_time} sec.')

    if UNEXPECTED_ERRORS:
        logger.error(
            f'{len(UNEXPECTED_ERRORS)} urls failed with unexpected errors (tracebacks above): {UNEXPECTED_ERRORS}. '
            f'Exit without writing output.'
        )
        sys.exit(1)

    links_to_track = unified_links(LINKS_TO_TRACK)
    links_to_trackable_resources = unified_links(LINKS_TO_TRACKABLE_RESOURCES)
    links_to_translations = unified_links(LINKS_TO_TRANSLATIONS)

    outputs = (
        (OUTPUT_FILENAME, BASELINE_FILENAME, links_to_track),
        (OUTPUT_RESOURCES_FILENAME, BASELINE_RESOURCES_FILENAME, links_to_trackable_resources),
        (OUTPUT_TRANSLATIONS_FILENAME, BASELINE_TRANSLATIONS_FILENAME, links_to_translations),
    )
    current_url_list = links_to_track | links_to_trackable_resources | links_to_translations

    old_url_list = set()
    for _, baseline_filename, links in outputs:
        try:
            with open(baseline_filename, 'r') as f:
                old_links = set([line.replace('\n', '') for line in f.readlines()])
        except IOError:
            continue

        old_url_list |= old_links

        shrink = len(old_links) - len(links)
        if shrink > ALLOWED_SHRINK_MIN_COUNT and len(links) < len(old_links) * ALLOWED_SHRINK_RATIO:
            logger.error(
                f'Shrink guard: {baseline_filename} would shrink from {len(old_links)} to {len(links)} links. '
                f'Looks like a partial crawl. Exit without writing output. '
                f'Set ALLOWED_SHRINK_RATIO=0 if the shrink is intentional'
            )
            sys.exit(1)

        deleted = old_links - current_url_list
        if ALLOWED_DELETED_MAX_COUNT and len(deleted) > ALLOWED_DELETED_MAX_COUNT:
            logger.error(
                f'Shrink guard: {len(deleted)} links would disappear from {baseline_filename} '
                f'(cap {ALLOWED_DELETED_MAX_COUNT}): {sorted(deleted)}. '
                f'Looks like transient drops. Exit without writing output. '
                f'Set ALLOWED_DELETED_MAX_COUNT=0 if the deletion is intentional'
            )
            sys.exit(1)

    logger.info(f'Is equal: {old_url_list == current_url_list}')
    logger.info(f'Deleted ({len(old_url_list - current_url_list)}): {old_url_list - current_url_list}')
    logger.info(f'Added ({len(current_url_list - old_url_list)}): {current_url_list - old_url_list}')

    for output_filename, _, links in outputs:
        with open(output_filename, 'w') as f:
            f.write('\n'.join(sorted(links)))
