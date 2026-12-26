"""Check the production parser without a live site or database."""

import pytest
from nassav.scraper.Javbus import Javbus


@pytest.mark.parametrize(
    ("href", "expected"),
    [
        ("/pics/cover/a.jpg", "https://media.example/pics/cover/a.jpg"),
        ("https://cdn.example/b.jpg", "https://cdn.example/b.jpg"),
    ],
)
def test_cover_url_extraction(href, expected):
    scraper = Javbus()
    scraper.domain = "media.example"
    html = f'<a class="bigImage" href="{href}"><img src="/thumbnail.jpg"></a>'
    assert scraper.parse_html(html, "TEST-001")["cover_url"] == expected
