"""Paths, network manners, and the list of collections to keep in sync.

Everything a person might reasonably want to change lives here. The data
directory can be moved with the GOSPEL_LIBRARY_DATA environment variable.
"""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = Path(os.environ.get("GOSPEL_LIBRARY_DATA", ROOT / "data")).expanduser()
LOG_DIR = DATA_DIR / "logs"
DB_PATH = DATA_DIR / "library.sqlite"
RAW_DB_PATH = DATA_DIR / "raw.sqlite"
WEB_DIR = ROOT / "web"
RESOURCES = Path(__file__).resolve().parent / "resources"

# --- Network manners -------------------------------------------------------
HOST = "https://www.churchofjesuschrist.org"
CONTENT_API = f"{HOST}/study/api/v3/language-pages/type/content"
LANG = "eng"

# The site serves its reader to browsers; a browser-like agent string is what
# it expects. The suffix identifies this tool so a sysadmin can see what it is.
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36 GospelLibraryPersonal/1.0"
)
MIN_INTERVAL = float(os.environ.get("GOSPEL_LIBRARY_MIN_INTERVAL", "0.5"))  # seconds between requests
TIMEOUT = (15, 60)  # connect, read
MAX_ATTEMPTS = 5

# --- Refresh policy --------------------------------------------------------
# A document fetched for the first time is checked again after RECHECK_FIRST
# days (conference talks get small edits in the weeks after a conference),
# and the interval doubles each time it comes back unchanged, up to the cap.
RECHECK_FIRST_DAYS = 7
RECHECK_MAX_DAYS = 120
NIGHTLY_RECHECK_BUDGET = int(os.environ.get("GOSPEL_LIBRARY_RECHECK_BUDGET", "400"))

# --- Server ----------------------------------------------------------------
SERVER_HOST = os.environ.get("GOSPEL_LIBRARY_HOST", "0.0.0.0")
SERVER_PORT = int(os.environ.get("GOSPEL_LIBRARY_PORT", "8777"))

# --- Collections -----------------------------------------------------------
# kind:
#   books        a set of book roots; each root's table of contents is walked
#                and every content page under it is fetched
#   conference   general conference, one book per conference (year, month)
#
# Roots are site URIs without the /study prefix, as the content API wants them.
FIRST_CONFERENCE_YEAR = 1971

COLLECTIONS: list[dict] = [
    {
        "slug": "scriptures",
        "title": "Scriptures",
        "kind": "books",
        "roots": [
            "/scriptures/ot",
            "/scriptures/nt",
            "/scriptures/bofm",
            "/scriptures/dc-testament",
            "/scriptures/pgp",
            "/scriptures/jst",
        ],
    },
    {
        "slug": "general-conference",
        "title": "General Conference",
        "kind": "conference",
    },
    {
        "slug": "come-follow-me",
        "title": "Come, Follow Me",
        "kind": "books",
        # The current year's manual plus next year's once it is published.
        # Roots that do not exist yet are skipped quietly and retried nightly.
        "roots": [
            "/manual/come-follow-me-for-home-and-church-old-testament-2026",
            "/manual/come-follow-me-for-home-and-church-new-testament-2027",
            "/manual/come-follow-me-for-home-and-church-doctrine-and-covenants-2025",
        ],
    },
    {
        "slug": "handbook",
        "title": "General Handbook",
        "kind": "books",
        "roots": ["/manual/general-handbook"],
    },
    {
        "slug": "preach-my-gospel",
        "title": "Preach My Gospel",
        "kind": "books",
        "roots": ["/manual/preach-my-gospel-2023"],
    },
    {
        "slug": "missionary-standards",
        "title": "Missionary Standards",
        "kind": "books",
        # The booklet, its supplement, and the service missionary edition
        # (which numbers its sections differently). The 2026 editions replaced the 2023
        # ones on the Church's site; the 2023 pages already held stay on the shelf.
        "roots": [
            "/manual/missionary-standards-for-disciples-of-jesus-christ-2026",
            "/manual/missionary-standards-for-disciples-of-jesus-christ-supplement-2026",
            "/manual/missionary-standards-for-disciples-of-jesus-christ-2023",
            "/manual/missionary-standards-for-disciples-of-jesus-christ-supplement-2023",
            "/manual/missionary-standards-service-missionaries-2025",
        ],
    },
    {
        "slug": "manuals",
        "title": "Books and manuals",
        "kind": "books",
        # Under headings on the shelf, in this order (web/lib/shelf-groups.js is written from
        # this by bin/gen-web-data.py). Addresses checked on the Church's site: the first two
        # groups on November 15, 2026, the rest on December 18, 2026 (bin/survey-library.py).
        "groups": [
            ("Books", [
                "/manual/jesus-the-christ",
                "/manual/gospel-principles",
                "/manual/true-to-the-faith",
                "/manual/our-heritage",
                "/history/saints-v1",
                "/history/saints-v2",
                "/history/saints-v3",
                "/history/saints-v4",
                "/manual/daughters-in-my-kingdom-the-history-and-work-of-relief-society",
                "/manual/gospel-topics-essays",
                "/manual/first-vision-accounts",
                "/manual/preparing-to-enter-the-holy-temple",
                "/manual/endowed-from-on-high",
                "/manual/doctrinal-mastery-core-document-2023",
                "/manual/scripture-helps-old-testament",
                "/manual/scripture-helps-new-testament",
                "/manual/teaching-in-the-saviors-way-2022",
                "/manual/for-the-strength-of-youth",
                "/manual/gospel-topics",
                "/manual/my-covenant-path",
                "/manual/gospel-foundations-digital-resource",
                "/manual/sacred-music-gospel-study-resource-pilot",
                "/manual/hear-him-launch",
                "/manual/easter-plan",
                "/manual/christmas-study-plan-2024",
            ]),
            ("Teachings of Presidents of the Church", [
                "/manual/teachings-joseph-smith",
                "/manual/teachings-brigham-young",
                "/manual/teachings-john-taylor",
                "/manual/teachings-wilford-woodruff",
                "/manual/teachings-of-presidents-of-the-church-lorenzo-snow",
                "/manual/teachings-joseph-f-smith",
                "/manual/teachings-heber-j-grant",
                "/manual/teachings-george-albert-smith",
                "/manual/teachings-david-o-mckay",
                "/manual/teachings-of-presidents-of-the-church-joseph-fielding-smith",
                "/manual/teachings-harold-b-lee",
                "/manual/teachings-spencer-w-kimball",
                "/manual/teachings-of-presidents-of-the-church-ezra-taft-benson",
                "/manual/teachings-of-presidents-of-the-church-howard-w-hunter",
                "/manual/teachings-of-presidents-of-the-church-gordon-b-hinckley",
                "/manual/teachings-of-presidents-of-the-church-thomas-s-monson",
                "/manual/teachings-of-presidents-of-the-church-russell-m-nelson",
            ]),
            ("Church history", [
                "/manual/revelations-in-context",
                "/church-historians-press/jsp-revelations",
                "/history/doctrine-and-covenants-historical-resources-2025",
                "/history/topics",
                "/church-historians-press/at-the-pulpit",
                "/church-historians-press/the-first-fifty-years-of-relief-society",
                "/church-historians-press/carry-on",
            ]),
            ("Institute: the scriptures", [
                "/manual/book-of-mormon-student-manual",
                "/manual/book-of-mormon-teacher-manual",
                "/manual/doctrine-and-covenants-student-manual-2017",
                "/manual/doctrine-and-covenants-teacher-manual-2017",
                "/manual/the-pearl-of-great-price-student-manual-2018",
                "/manual/the-pearl-of-great-price-teacher-manual-2018",
                "/manual/new-testament-student-manual",
                "/manual/new-testament-institute-teacher-manual-2024",
                "/manual/old-testament-institute-teacher-manual-2026",
            ]),
            ("Institute: gospel courses", [
                "/manual/foundations-of-the-restoration-teacher-material-2019",
                "/manual/foundations-of-the-restoration-class-preparation-material-2019",
                "/manual/jesus-christ-and-his-everlasting-gospel-teacher-material-2023",
                "/manual/jesus-christ-and-his-everlasting-gospel-class-prep-material-2023",
                "/manual/teachings-and-doctrine-of-the-book-of-mormon-teacher-material-2021",
                "/manual/teachings-and-doctrine-of-the-book-of-mormon-class-prep-material-2021",
                "/manual/the-eternal-family-teacher-material-2022",
                "/manual/the-eternal-family-class-prep-material-2022",
                "/manual/doctrines-of-the-gospel-student-manual",
                "/manual/doctrines-of-the-gospel",
                "/manual/church-history-in-the-fulness-of-times",
                "/manual/church-history-teacher-manual",
                "/manual/latter-day-saint-history-1815-1846-teacher-material",
                "/manual/presidents-of-the-church-student-manual",
                "/manual/presidents-of-the-church-teacher-manual-religion-345",
                "/manual/teachings-of-the-living-prophets-student-manual-2016",
                "/manual/teachings-of-the-living-prophets-teacher-manual-2016",
                "/manual/eternal-marriage-student-manual",
                "/manual/preparing-for-an-eternal-marriage",
                "/manual/building-an-eternal-marriage-teacher-manual",
                "/manual/answering-my-gospel-questions-teacher-material",
                "/manual/the-divine-gift-of-forgiveness-teacher-material",
                "/manual/scripture-study-the-power-of-the-word-teacher-manual",
                "/manual/missionary-preparation-teacher-manual-2025",
            ]),
            ("Seminary", [
                "/manual/old-testament-seminary-student-manual-2026",
                "/manual/old-testament-seminary-manual-2026",
                "/manual/new-testament-seminary-student-manual-2027",
                "/manual/new-testament-seminary-manual-2027",
                "/manual/doctrine-and-covenants-seminary-teacher-manual-2025",
                "/manual/book-of-mormon-seminary-teacher-manual-2024",
                "/manual/book-of-mormon-seminary-student-manual-2024",
                "/manual/new-testament-seminary-teacher-manual-2023",
                "/manual/new-testament-seminary-student-manual-2023",
            ]),
            ("Come, Follow Me: earlier years", [
                "/manual/come-follow-me-for-home-and-church-book-of-mormon-2024",
                "/manual/come-follow-me-for-individuals-and-families-new-testament-2023",
                "/manual/come-follow-me-for-individuals-and-families-old-testament-2022",
                "/manual/come-follow-me-for-individuals-and-families-book-of-mormon-2020",
                "/manual/come-follow-me-for-individuals-and-families-new-testament-2019",
            ]),
            ("Missionary lessons", [
                "/manual/the-restoration",
                "/manual/the-plan-of-salvation",
                "/manual/the-gospel",
                "/manual/the-word-of-wisdom",
                "/manual/chastity",
                "/manual/tithing-and-fast-offerings",
                "/manual/learning-and-serving-in-the-church",
                "/manual/resource-booklet-adjusting-to-missionary-life",
                "/manual/on-holy-ground",
            ]),
            ("Sunday School: Gospel Doctrine", [
                "/manual/old-testament-gospel-doctrine-teachers-manual",
                "/manual/old-testament-class-member-study-guide",
                "/manual/new-testament-gospel-doctrine-teachers-manual",
                "/manual/new-testament-class-member-study-guide",
                "/manual/book-of-mormon-gospel-doctrine-teachers-manual",
                "/manual/book-of-mormon-class-member-study-guide",
                "/manual/doctrine-and-covenants-and-church-history-gospel-doctrine-teachers-manual",
                "/manual/doctrine-and-covenants-and-church-history-class-member-study-guide",
            ]),
            ("Teaching, family, and older manuals", [
                "/manual/teaching-no-greater-call-a-resource-guide-for-gospel-teaching",
                "/manual/family-home-evening-resource-book",
                "/manual/marriage-and-family-relations-participants-study-guide",
                "/manual/strengthening-the-family-resource-guide-for-parents",
                "/manual/strengthening-marriage-resource-guide-for-couples",
                "/manual/families-and-temples",
                "/manual/duties-and-blessings-of-the-priesthood-basic-manual-for-priesthood-holders-part-a",
                "/manual/duties-and-blessings-of-the-priesthood-basic-manual-for-priesthood-holders-part-b",
                "/manual/the-latter-day-saint-woman-basic-manual-for-women-part-a",
                "/manual/the-latter-day-saint-woman-basic-manual-for-women-part-b",
                "/manual/muslims-and-latter-day-saints",
                "/manual/religious-freedom",
            ]),
        ],
    },
    {
        "slug": "hymns",
        "title": "Hymns",
        "kind": "books",
        # The 1985 hymnbook and Hymns for Home and Church (which grows as the
        # Church releases more of it; the nightly sync picks the new ones up).
        "roots": ["/manual/hymns", "/music/hymns-for-home-and-church"],
    },
    {
        "slug": "study-helps",
        "title": "Study Helps",
        "kind": "books",
        # Topical Guide, Bible Dictionary, Guide to the Scriptures. Thousands of
        # small pages, so this collection is synced last.
        "roots": ["/scriptures/tg", "/scriptures/bd", "/scriptures/gs"],
    },
]


for _c in COLLECTIONS:
    if "groups" in _c:
        _c["roots"] = [r for _, roots in _c["groups"] for r in roots]


def collection(slug: str) -> dict:
    for c in COLLECTIONS:
        if c["slug"] == slug:
            return c
    raise KeyError(slug)


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOG_DIR.mkdir(parents=True, exist_ok=True)
