"""Render the board's folded check mark with a 16-unit vector grid. No dependencies."""
from pathlib import Path
from struct import pack
from zlib import compress, crc32


def mark(x, y):
    # Two upright cards connected by a tick. Keep each stroke >= 2px at 16px.
    if 3 <= x < 5.5 and 3.5 <= y < 12.5:
        return (244, 255, 251)
    if 10.5 <= x < 13 and 3.5 <= y < 12.5:
        return (105, 244, 196)
    if 5.5 <= x < 10.5 and abs(x - 8) + y >= 6 and abs(x - 8) + y < 9.5:
        return (244, 255, 251) if x + y < 14 else (105, 244, 196)
    return (11, 70, 70)


def chunk(key, data):
    return pack('>I', len(data)) + key + data + pack('>I', crc32(key + data))


def png(size=192):
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            samples = [mark((x + i) * 16 / size, (y + j) * 16 / size)
                       for i in (.25, .75) for j in (.25, .75)]
            rows.extend(round(sum(channel) / 4) for channel in zip(*samples))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', compress(bytes(rows), 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    (Path(__file__).resolve().parents[1] / 'plugin' / 'board-icon.png').write_bytes(png())
