import asyncio
import html
import logging
import os
import re
from typing import Any, Awaitable, Tuple

import httpx

COMMIT_SHA = os.environ['COMMIT_SHA']

# commits for test alert builder
# COMMIT_SHA = '4015bd9c48b45910727569fff5e770000d85d207' # all clients + server and test server + web
# COMMIT_SHA = '9cc3f0fb7c390c8cb8b789e9377f10ed5e80a089' # web and web res together
# COMMIT_SHA = '4efaf918af43054ba3ff76068e83d135a9a2535d' # web
# COMMIT_SHA = 'e2d725c2b3813d7c170f50b0ab21424a71466f6d' # web res

TELEGRAM_BOT_TOKEN = os.environ['TELEGRAM_BOT_TOKEN']
DISCORD_BOT_TOKEN = os.environ['DISCORD_BOT_TOKEN']
GITHUB_PAT = os.environ['GITHUB_PAT']

REPOSITORY = os.environ.get('REPOSITORY', 'MarshalX/telegram-crawler')
ROOT_TREE_DIR = os.environ.get('ROOT_TREE_DIR', 'data')

CHAT_ID = os.environ.get('CHAT_ID', '@tgcrawl')
DISCORD_CHANNEL_ID = os.environ.get('DISCORD_CHANNEL_ID', '1116390634249523283')

BASE_GITHUB_API = 'https://api.github.com/'
GITHUB_LAST_COMMITS = 'repos/{repo}/commits/{sha}'

BASE_TELEGRAM_API = 'https://api.telegram.org/bot{token}/'
TELEGRAM_SEND_RICH_MESSAGE = 'sendRichMessage'

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)
# httpx logs request URLs, and the Telegram one contains the bot token
logging.getLogger('httpx').setLevel(logging.WARNING)

STATUS_TO_EMOJI = {
    'added': '✅',
    'modified': '📝',
    'removed': '❌',
    'renamed': '🔄',
    'copied': '📋',
    'changed': '📝',
    'unchanged': '📝',
}
STATUS_TO_HEADING = {
    'added': 'New',
    'modified': 'Modified',
    'removed': 'Removed',
    'renamed': 'Renamed',
    'copied': 'Copied',
    'changed': 'Modified',
    'unchanged': 'Modified',
}

CORE_DOMAIN = 'core.telegram.org'
MIRROR_DOMAINS = ('corefork.telegram.org', 'blogfork.telegram.org')

AVAILABLE_HASHTAGS = {
    'web_tr', 'web_res', 'web', 'server', 'test_server', 'client',
    'ios', 'macos', 'android', 'android_dl', 'mini_app', 'wallet'
}
HASHTAGS_PATTERNS = {
    # regex will be more flexible. for example, in issue with double hashtag '#web #web_res' when data/res not changed
    'web_tr': os.path.join(ROOT_TREE_DIR, 'web_tr'),
    'web_res': os.path.join(ROOT_TREE_DIR, 'web_res'),
    'web': os.path.join(ROOT_TREE_DIR, 'web'),
    'server': os.path.join(ROOT_TREE_DIR, 'server'),
    'test_server': os.path.join(ROOT_TREE_DIR, 'server', 'test'),
    'client': os.path.join(ROOT_TREE_DIR, 'client'),
    'ios': os.path.join(ROOT_TREE_DIR, 'client', 'ios-beta'),
    'macos': os.path.join(ROOT_TREE_DIR, 'client', 'macos-beta'),
    'android': os.path.join(ROOT_TREE_DIR, 'client', 'android-beta'),
    'android_dl': os.path.join(ROOT_TREE_DIR, 'client', 'android-stable-dl'),
    'mini_app': os.path.join(ROOT_TREE_DIR, 'mini_app'),
    'wallet': os.path.join(ROOT_TREE_DIR, 'mini_app', 'wallet'),
}
# order is important!
PATHS_TO_REMOVE_FROM_ALERT = [
    os.path.join(ROOT_TREE_DIR, 'web_tr'),
    os.path.join(ROOT_TREE_DIR, 'web_res'),
    os.path.join(ROOT_TREE_DIR, 'web'),
    os.path.join(ROOT_TREE_DIR, 'server'),
    os.path.join(ROOT_TREE_DIR, 'client'),
    os.path.join(ROOT_TREE_DIR, 'mini_app'),
]

FORUM_CHAT_ID = '@tfcrawl'
HASHTAG_TO_TOPIC = {
    'web': '2200',
    'web_tr': '2202',
    'web_res': '2206',
    'server': '2317',
    'ios': '2194',
    'macos': '2187',
    'android': '2190',
    'android_dl': '12235',
    'wallet': '5685',
}

GITHUB_API_LIMIT_PER_HOUR = 5_000
COUNT_OF_RUNNING_WORKFLOW_AT_SAME_TIME = 5  # just random number ;d

ROW_PER_STATUS = 5

LAST_PAGE_NUMBER_REGEX = r'page=(\d+)>; rel="last"'


async def send_req_until_success(session: httpx.AsyncClient, **kwargs) -> Tuple[dict[str, Any], int]:
    delay = 5  # in sec
    count_of_retries = int(GITHUB_API_LIMIT_PER_HOUR / COUNT_OF_RUNNING_WORKFLOW_AT_SAME_TIME / delay)

    last_page_number = 1
    retry_number = 1
    while retry_number <= count_of_retries:
        retry_number += 1

        res = await session.get(**kwargs)
        if res.status_code != 200:
            await asyncio.sleep(delay)
            continue

        json = res.json()

        pagination_data = res.headers.get('Link', '')
        matches = re.findall(LAST_PAGE_NUMBER_REGEX, pagination_data)
        if matches:
            last_page_number = int(matches[0])

        return json, last_page_number

    raise RuntimeError('Surprise. Time is over')


def get_page(path: str) -> str:
    # mirrors and the .md copy are the same docs page
    for domain in MIRROR_DOMAINS:
        if path.startswith(domain):
            path = CORE_DOMAIN + path[len(domain):]
    return path.removesuffix('.md')


def build_files_block(paths_by_heading: dict[str, list[str]]) -> str:
    groups = ''
    for heading, paths in paths_by_heading.items():
        if not paths:
            continue

        pages = {}
        for path in paths:
            page = get_page(path)
            if page not in pages or path == page:   # prefer the core path when both are changed
                pages[page] = path

        rows = list(pages.values())[:ROW_PER_STATUS]
        items = ''.join(f'<li><code>{html.escape(path, quote=False)}</code></li>' for path in rows)
        # folded mirrors are counted here too, so every group adds up to its count
        if len(paths) > len(rows):
            items += f'<li>{len(paths) - len(rows)} more</li>'

        groups += f'<p><b>{heading} · {len(paths)}</b></p><ul>{items}</ul>'

    total = sum(len(paths) for paths in paths_by_heading.values())
    summary = f'{total} file{"s" if total != 1 else ""} changed'
    return f'<details><summary>{summary}</summary>{groups}</details>'


async def send_telegram_alert(session: httpx.AsyncClient, rich_html: str, thread_id=None) -> httpx.Response:
    payload = {
        'chat_id': CHAT_ID,
        'rich_message': {'html': rich_html},
    }
    if thread_id:
        payload['chat_id'] = FORUM_CHAT_ID
        payload['message_thread_id'] = int(thread_id)

    return await session.post(
        url=f'{BASE_TELEGRAM_API}{TELEGRAM_SEND_RICH_MESSAGE}'.format(token=TELEGRAM_BOT_TOKEN), json=payload
    )


async def send_discord_alert(
        session: httpx.AsyncClient, commit_hash: str, commit_url: str, fields: list[dict[str, Any]], hashtags: str
) -> httpx.Response:
    url = f'https://discord.com/api/channels/{DISCORD_CHANNEL_ID}/messages'

    headers = {
        'Authorization': f'Bot {DISCORD_BOT_TOKEN}',
    }

    embed_data = {
        'title': f'New changes in Telegram ({commit_hash})',
        'color': 0xe685cc,
        'url': commit_url,
        'fields': fields,
        'author': {
            'name': 'Marshal',
            'url': 'https://github.com/MarshalX',
            'icon_url': 'https://avatars.githubusercontent.com/u/15520314?v=4',
        },
        'footer': {
            'text': hashtags,
        }
    }

    payload = {
        'embed': embed_data
    }

    return await session.post(url=url, headers=headers, json=payload)


async def try_to_send(destination: str, request: Awaitable[httpx.Response]) -> bool:
    try:
        response = await request
    except httpx.HTTPError as e:
        logger.error(f'Failed to send alert to {destination}: {e!r}')
        return False

    if response.status_code != 200:
        logger.error(f'Alert to {destination} was rejected: {response.status_code} {response.text}')
        return False

    logger.debug(response.content)
    return True


async def main() -> None:
    async with httpx.AsyncClient(timeout=60, follow_redirects=True) as session:
        commit_data, last_page = await send_req_until_success(
            session=session,
            url=f'{BASE_GITHUB_API}{GITHUB_LAST_COMMITS}'.format(repo=REPOSITORY, sha=COMMIT_SHA),
            headers={
                'Authorization': f'token {GITHUB_PAT}'
            }
        )
        commit_files = commit_data['files']

        coroutine_list = list()
        for current_page in range(2, last_page + 1):
            coroutine_list.append(send_req_until_success(
                session=session,
                url=f'{BASE_GITHUB_API}{GITHUB_LAST_COMMITS}?page={current_page}'.format(
                    repo=REPOSITORY, sha=COMMIT_SHA
                ),
                headers={
                    'Authorization': f'token {GITHUB_PAT}'
                }
            ))

        paginated_responses = await asyncio.gather(*coroutine_list)
        for json_response, _ in paginated_responses:
            commit_files.extend(json_response['files'])

        commit_files = [file for file in commit_files if 'translations.telegram.org/' not in file['filename']]
        if not commit_files:
            return

        commit_hash = commit_data['sha'][:7]
        html_url = commit_data['html_url']

        alert_hashtags = set()

        global AVAILABLE_HASHTAGS
        available_hashtags = AVAILABLE_HASHTAGS.copy()

        paths_by_heading = {heading: [] for heading in STATUS_TO_HEADING.values()}
        changes_md = {k: [] for k in STATUS_TO_EMOJI.keys()}
        for file in commit_files:
            for available_hashtag in available_hashtags:
                pattern = HASHTAGS_PATTERNS[available_hashtag]
                if pattern in file['filename']:
                    alert_hashtags.add(available_hashtag)

            # optimize substring search
            available_hashtags -= alert_hashtags

            changed_url = file['filename'].replace('.html', '')
            for path_to_remove in PATHS_TO_REMOVE_FROM_ALERT:
                if changed_url.startswith(path_to_remove):
                    changed_url = changed_url[len(path_to_remove) + 1:]
                    break   # can't occur more than one time

            paths_by_heading[STATUS_TO_HEADING[file['status']]].append(changed_url)
            changes_md[file['status']].append(f'- {changed_url}')

        discord_embed_fields = []
        for status, text_list in changes_md.items():
            if not text_list:
                continue

            discord_field_value = '\n'.join(text_list[:ROW_PER_STATUS]) + '\n'

            if len(text_list) > ROW_PER_STATUS:
                count = len(text_list) - ROW_PER_STATUS
                discord_field_value += f'And **{count}** {status} actions more..\n'

            discord_embed_fields.append({
                'name': f'{STATUS_TO_EMOJI[status]} {status.capitalize()}',
                'value': discord_field_value,
                'inline': False
            })

        alert_html = f'<p><b>New changes of Telegram</b></p>{build_files_block(paths_by_heading)}'
        footer = f'<footer><a href="{html_url}">{REPOSITORY}</a></footer>'
        logger.info(alert_html + footer)

        if 'web_tr' in alert_hashtags or 'web_res' in alert_hashtags:
            alert_hashtags.remove('web')

        for hashtag, topic_thread_id in HASHTAG_TO_TOPIC.items():
            if hashtag in alert_hashtags:
                logger.info(f'Sending alert to the forum. Topic: {topic_thread_id}')
                await try_to_send(
                    f'forum topic {topic_thread_id}', send_telegram_alert(session, alert_html + footer, topic_thread_id)
                )

        hashtags = ' '.join([f'#{hashtag}' for hashtag in sorted(alert_hashtags)])
        if hashtags:
            alert_html += f'<p>{hashtags}</p>'

        is_channel_post_sent = await try_to_send('the channel', send_telegram_alert(session, alert_html + footer))
        await try_to_send(
            'Discord', send_discord_alert(session, commit_hash, html_url, discord_embed_fields, hashtags)
        )

        if not is_channel_post_sent:
            raise SystemExit('The channel post was not sent')


if __name__ == '__main__':
    asyncio.get_event_loop().run_until_complete(main())
