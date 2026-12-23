"""Writes the small files the tests read. Run from anywhere: python3 make-fixtures.py (needs pypdf, cryptography, Pillow)."""
import io
import pathlib
import random

from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf._encryption import Encryption
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

out = pathlib.Path(__file__).parent / 'fixtures'


def photo(mode: str, width: int, height: int) -> Image.Image:
    rng = random.Random(7)
    image = Image.new(mode, (width, height))
    bands = len(image.getbands())
    px = image.load()
    for y in range(height):
        for x in range(width):
            v = [(x * (c + 2) // 3 + y * (3 - c % 3) // 2 + rng.randrange(12)) % 256 for c in range(bands)]
            px[x, y] = v[0] if bands == 1 else tuple(v)
    return image


def jpeg(mode: str, name: str) -> None:
    buffer = io.BytesIO()
    photo(mode, 240, 180).save(buffer, 'JPEG', quality=92)
    (out / name).write_bytes(buffer.getvalue())


def encrypted(name: str, algorithm: str, user: str, owner: str) -> None:
    writer = PdfWriter()
    page = writer.add_blank_page(300, 200)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    content = DecodedStreamObject()
    content.set_data(b'BT /F1 14 Tf 20 100 Td (Secret words stay here) Tj ET\n' * 1)
    page[NameObject('/Resources')] = DictionaryObject(
        {NameObject('/Font'): DictionaryObject({NameObject('/F1'): writer._add_object(font)})})
    page[NameObject('/Contents')] = writer._add_object(content)
    writer.add_metadata({'/Title': 'An encrypted test file'})
    writer.encrypt(user_password=user, owner_password=owner, algorithm=algorithm)
    with open(out / name, 'wb') as handle:
        writer.write(handle)
    reader = PdfReader(out / name)
    assert reader.decrypt(user) and 'Secret' in reader.pages[0].extract_text()


jpeg('L', 'gray.jpg')
jpeg('CMYK', 'cmyk.jpg')
jpeg('RGB', 'rgb.jpg')
for name, algorithm in [('rc4', 'RC4-128'), ('aes128', 'AES-128'), ('aes256', 'AES-256')]:
    encrypted(f'{name}-owner.pdf', algorithm, '', 'owner-secret')
    encrypted(f'{name}-user.pdf', algorithm, 'open sesame', 'owner-secret')

# A file whose owner password is empty: only a reader that is given '' may open it. pypdf would use the user password in
# its place, so its encoding step is told to encode this one placeholder as empty.
encode = Encryption._encode_password
Encryption._encode_password = lambda self, p, **kw: b'' if p == 'none' else encode(self, p, **kw)
encrypted('aes256-empty-owner.pdf', 'AES-256', 'open sesame', 'none')
