"""Shared checks on retrieved text, independent of the language model."""
import re
import unicodedata

JAPANESE = re.compile(r"[ぁ-ゟァ-ヿ㐀-鿿]")
PARAMETERS = (
    ("torque", "トルク"), ("rpm", "rotation speed", "回転数", "回転速度"),
    ("pressure", "圧力"), ("temperature", "温度"), ("voltage", "電圧"),
    ("electric current", "amperage", "current rating", "電流"), ("tolerance", "公差"),
    ("clearance", "クリアランス", "隙間"), ("calibration", "校正"),
    ("operating limit", "運転限界"),
)


def normalize(text):
    return unicodedata.normalize("NFKC", text).casefold().replace("−", "-").replace("‑", "-")


def parameters(text):
    text = normalize(text)
    result = {group[0] for group in PARAMETERS if any(
        term in text if JAPANESE.search(term) else re.search(r"(?<![a-z])" + re.escape(term) + r"(?![a-z])", text)
        for term in group)}
    if re.search(r"\bcurrent\b(?!\s+(?:step|status|revision|version|procedure|task|model|file|page)\b)", text):
        result.add("electric current")
    return result


def identifiers(text):
    # Keep codes such as AB-102 distinct even when the surrounding text is Japanese.
    return set(re.findall(r"(?<![a-z0-9])[a-z]+(?:[-_][a-z]+)*[-_]?[0-9]+(?:[-_][a-z0-9]+)*[a-z]*(?![a-z0-9])",
                          normalize(text)))


def terms(text):
    value = normalize(text)
    words = set(re.findall(r"[a-z0-9]+", value)) - {
        "the", "to", "for", "is", "are", "a", "of", "on", "in", "how", "what", "do", "i", "it", "and", "or"}
    for run in re.findall(r"[ぁ-ゟァ-ヿ㐀-鿿]+", value):
        words.update(run[i:i+2] for i in range(len(run)-1))
    return words | parameters(value) | identifiers(value)


# Preserve case for unit prefixes. Never silently convert units during validation.
_MEASURE = re.compile(
    r"(?<![0-9.])([+±-]?\d+(?:[.,]\d+)?)\s*"
    r"(°[CF]|[Nn][·・ ]?[mM]|[kM]?Pa|bar|psi|rpm|RPM|回/分|度C|[mk]?V|m?A|[kM]?Hz|[km]?W|"
    r"mm|cm|μm|mL|ml|kg|mg|m|g|%|秒|分間|時間|minutes?|seconds?|hours?|s|min)(?![a-zA-Z])"
)


_UNITS = {
    "second": "s", "seconds": "s", "秒": "s", "minute": "min", "minutes": "min", "分間": "min",
    "hour": "h", "hours": "h", "時間": "h", "RPM": "rpm", "回/分": "rpm", "度C": "°C",
}


def measurements(text):
    text = unicodedata.normalize("NFKC", text).replace("−", "-")
    return {(num, re.sub(r"[ ·・]", "", _UNITS.get(unit, unit))) for num, unit in _MEASURE.findall(text)}


def unsupported_details(claim, evidence):
    return bool(measurements(claim) - measurements(evidence) or identifiers(claim) - identifiers(evidence))


def in_language(text, language):
    if language == "ja":
        return bool(JAPANESE.search(text))
    return bool(re.search("[A-Za-z]", text)) and not JAPANESE.search(text)


def text_language(text):
    # Japanese documents often contain Latin product codes.
    return "ja" if len(JAPANESE.findall(text)) * 2 > len(re.findall("[a-zA-Z]", text)) else "en"
