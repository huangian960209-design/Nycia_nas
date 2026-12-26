"""
测试 Javbus 女优名解析

功能：验证女优名从 img title 属性正确提取，不会被截断

运行方法：
    uv run pytest tests/test_javbus_actor_parsing.py -v
"""

from nassav.scraper.Javbus import Javbus


def test_extract_from_img_title_attribute():
    """完整姓名来自图片标题，页面显示名可能被截断。"""
    scraper = Javbus()
    scraper.domain = "media.example"
    html = """
    <meta name="description" content="【發行日期】2025-12-19，【長度】98分鐘，(TEST-001)Example">
    <span class="genre"><label><input type="checkbox"><a>Drama</a></label></span>
    <div id="avatar-waterfall">
        <a class="avatar-box" href="/star/305">
            <div class="photo-frame">
                <img src="/pics/actress/305_a.jpg" title="めぐり（藤浦めぐ）">
            </div>
            <span>めぐり（藤</span>
        </a>
        <a class="avatar-box" href="/star/123">
            <div class="photo-frame">
                <img src="https://cdn.example/123.jpg" title="测试演员（完整名字）">
            </div>
            <span>测试演员（完</span>
        </a>
    </div>
    """

    result = scraper.parse_html(html, "TEST-001")
    assert result["avid"] == "TEST-001"
    assert result["title"] == "Example"
    assert result["release_date"] == "2025-12-19"
    assert result["duration"] == "98分钟"
    assert result["genres"] == ["Drama"]
    assert result["actors"] == ["めぐり（藤浦めぐ）", "测试演员（完整名字）"]
    assert result["actor_avatars"] == {
        "めぐり（藤浦めぐ）": "https://media.example/pics/actress/305_a.jpg",
        "测试演员（完整名字）": "https://cdn.example/123.jpg",
    }
