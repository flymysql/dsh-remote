# 静态检查工作区预览。切换页签前，浏览器可能尚未加载隐藏的图片。
import re
import sys
from pathlib import Path

from PIL import Image

docs = Path(__file__).resolve().parents[1] / 'docs'
html = (docs / 'index.html').read_text(encoding='utf-8')
css = re.search(r'<style>(.*?)</style>', html, re.S).group(1)


def rule(selector):
    match = re.search(r'(?:^|})\s*' + re.escape(selector) + r'\s*{([^}]*)}', css)
    if not match:
        return {}
    return dict(re.findall(r'([\w-]+)\s*:\s*([^;]+)', match.group(1)))


# 窄图由各自的选择器限制宽度，宽图受外层 .wrap 限制。
problems = []
wrap = re.match(r'min\((\d+)px,', rule('.wrap').get('width', ''))
if not wrap:
    sys.exit('无法确定 .wrap 的最大宽度')
max_width = int(wrap[1])
panels = re.findall(r'<div class="shot-panel"[^>]* id="([^"]+)"[^>]*>\s*<img ([^>]+)>', html)
if not panels or len(panels) != html.count('class="shot-panel"'):
    problems.append('未能读取所有工作区预览图')

for panel, attributes in panels:
    attrs = dict(re.findall(r'(\w+)="([^"]*)"', attributes))
    with Image.open(docs / attrs['src']) as image:
        width, height = image.size
    if (attrs.get('width'), attrs.get('height')) != (str(width), str(height)):
        problems.append(f'{panel} 标注尺寸与原图 {width}×{height} 不符')

    style = {**rule('img'), **rule('.shot-panel img'), **rule(f'#{panel} img')}
    if style.get('height') != 'auto' or style.get('object-fit') == 'cover':
        problems.append(f'{panel} 可能拉伸或裁剪原图')
    if style.get('width') != '100%':
        problems.append(f'{panel} 未按容器宽度自适应')
    cap = re.fullmatch(r'(\d+)px', style.get('max-width', ''))
    limit = int(cap[1]) if cap else max_width
    if limit > width:
        problems.append(f'{panel} 宽度上限 {limit}px 超出原图宽度 {width}px')
    print(f'{panel}  {width}×{height}  最大宽度 {limit}px')

for problem in problems:
    print(problem, file=sys.stderr)
sys.exit(1 if problems else 0)
