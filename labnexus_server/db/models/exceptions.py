class JWTSecurityError(Exception):
    """Base exception for JWT security issues."""


class JWTSecretCompromised(JWTSecurityError):
    """Raised when JWT secret is not found or potentially compromised."""

    def __init__(
        self, message="JWT secret not found in database. Possible security breach."
    ):
        self.message = message
        super().__init__(self.message)
