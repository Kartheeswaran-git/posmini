"""Makes the ADMIN_PASSWORD_HASH line for backend/app.py (vendor-side only).

    python3 licensor/admin_password.py

Type the new admin password; paste the printed line over ADMIN_PASSWORD_HASH in backend/app.py.
Changing the password also cancels any expiry dates that were set with the old one.
"""
import getpass, hashlib, os

password = getpass.getpass("New admin password: ")
if len(password) < 6 or password != getpass.getpass("Repeat: "):
    raise SystemExit("Passwords differ or are shorter than 6 characters")
salt = os.urandom(16)
print(f'ADMIN_PASSWORD_HASH = "pbkdf2${salt.hex()}${hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000).hex()}"')
