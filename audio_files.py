"""Проверка формата по содержимому: одного расширения файла недостаточно."""
import io
import wave


def audio_extension(raw):
    if raw.startswith(b"RIFF") and raw[8:12] == b"WAVE":
        try:
            with wave.open(io.BytesIO(raw)) as audio:
                if audio.getnframes() > 0 and audio.readframes(1):
                    return ".wav"
        except (wave.Error, EOFError):
            pass
    if raw.startswith(b"OggS\x00") and (b"\x01vorbis" in raw[:128] or b"OpusHead" in raw[:128]):
        return ".ogg"
    # MP3 может начинаться с ID3-тегов; после них должен идти заголовок аудиокадра.
    offset = 0
    if raw.startswith(b"ID3") and len(raw) >= 10:
        if any(byte & 0x80 for byte in raw[6:10]):
            return None
        size = 0
        for byte in raw[6:10]:
            size = (size << 7) | byte
        offset = 10 + size
    frame = raw[offset:offset + 4]
    if len(frame) == 4 and frame[0] == 255 and frame[1] & 0xE0 == 0xE0:
        version, layer = (frame[1] >> 3) & 3, (frame[1] >> 1) & 3
        bitrate, frequency = frame[2] >> 4, (frame[2] >> 2) & 3
        if version != 1 and layer == 1 and bitrate not in (0, 15) and frequency != 3 and len(raw) > offset + 100:
            return ".mp3"
    return None
