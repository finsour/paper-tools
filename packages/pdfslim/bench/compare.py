"""Reads the rows of compare.mjs on stdin and adds text and picture comparison of the first 8 pages."""
import json
import sys

import numpy as np
import pypdfium2 as pdfium


def read(path):
    document = pdfium.PdfDocument(path)
    pages = min(len(document), 8)
    text = [document[k].get_textpage().get_text_range() for k in range(pages)]
    images = [np.asarray(document[k].render(scale=1).to_pil().convert('L'), dtype=np.int16) for k in range(pages)]
    return len(document), text, images


for row in json.load(sys.stdin):
    line = f"{row['name']} {row['size'] // 1024}KB"
    if 'error' in row:
        print(f"{line} ERROR {row['ms']}ms {row['error'][:100]}")
        continue
    line += f" {row['percent']}% {row['ms']}ms"
    if row.get('signed'):
        line += ' signed'
    if 'after' in row:
        try:
            count, text, images = read(row['before'])
        except Exception as error:
            print(f'{line} (original unreadable for pdfium: {str(error)[:60]})')
            continue
        try:
            new_count, new_text, new_images = read(row['after'])
        except Exception as error:
            print(f'{line} BROKEN {str(error)[:60]}')
            continue
        diff = [np.abs(a - b).mean() if a.shape == b.shape else 99 for a, b in zip(images, new_images)]
        line += f" diff {np.mean(diff or [0]):.2f} worst {max(diff or [0]):.2f}"
        if new_text != text:
            line += ' TEXT-DIFFERS'
        if new_count != count:
            line += f' PAGES {count}->{new_count}'
    if row.get('skipped'):
        line += f" [{row['skipped']}]"
    print(line)
