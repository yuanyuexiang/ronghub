"""The signed and encrypted wire format shared by both charging directions."""

import base64
import hmac
import json
from decimal import Decimal

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


class ChargingWire:
    def __init__(self, sig_secret: bytes, data_secret: bytes, data_iv: bytes):
        self.cipher = Cipher(algorithms.AES(data_secret), modes.CBC(data_iv))
        self.signing_key = sig_secret

    def sign(self, value: str) -> str:
        return hmac.new(self.signing_key, value.encode(), "md5").hexdigest().upper()

    def matches(self, value: str, signature: str) -> bool:
        return signature.isascii() and hmac.compare_digest(self.sign(value), signature.upper())

    def encrypt(self, payload: dict) -> str:
        pad = padding.PKCS7(128).padder()
        encrypt = self.cipher.encryptor()
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        raw = pad.update(data) + pad.finalize()
        return base64.b64encode(encrypt.update(raw) + encrypt.finalize()).decode("ascii")

    def decrypt(self, data: str) -> dict:
        decrypt = self.cipher.decryptor()
        decrypted = decrypt.update(base64.b64decode(data, validate=True)) + decrypt.finalize()
        unpad = padding.PKCS7(128).unpadder()
        result = json.loads(unpad.update(decrypted) + unpad.finalize(), parse_float=Decimal)
        if not isinstance(result, dict):
            raise TypeError("Charging data must be a JSON object")
        return result

    def response(self, payload: dict) -> dict:
        data = self.encrypt(payload)
        return {"Ret": 0, "Msg": "", "Data": data, "Sig": self.sign("0" + data)}
