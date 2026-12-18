import asyncio
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from functools import lru_cache

from loguru import logger
from pydantic import BaseModel, EmailStr


# Pydantic models for config and data validation
class SMTPConfig(BaseModel):
    """Configuration for SMTP connection."""

    server: str
    port: int
    username: str | None = None
    password: str | None = None
    use_tls: bool = True
    require_auth: bool = True


class EmailContent(BaseModel):
    """Schema for email content."""

    sender: EmailStr
    recipients: list[EmailStr]
    subject: str
    body: str
    html_body: str | None = None
    cc: list[EmailStr] | None = None
    bcc: list[EmailStr] | None = None
    headers: dict[str, str] | None = None


class EmailSender:
    """
    A class to handle sending emails via SMTP servers with flexible authentication options.
    """

    def __init__(
        self,
        smtp_server: str,
        smtp_port: int,
        username: str | None = None,
        password: str | None = None,
        use_tls: bool = True,
        require_auth: bool = True,
        skip_hello: bool = False,
    ):
        """
        Initialize the EmailSender with SMTP server details.

        Args:
            smtp_server (str): SMTP server hostname
            smtp_port (int): SMTP server port
            username (Optional[str]): SMTP authentication username (if required)
            password (Optional[str]): SMTP authentication password (if required)
            use_tls (bool): Whether to use TLS encryption (default True)
            require_auth (bool): Whether authentication is required (default True)
        """
        self.smtp_server = smtp_server
        self.smtp_port = smtp_port
        self.username = username
        self.password = password
        self.use_tls = use_tls
        self.require_auth = require_auth
        self.skip_hello = skip_hello

    def _connect_smtp(self) -> smtplib.SMTP | None:
        """
        Helper method to establish and authenticate the SMTP connection.
        Returns the server instance or None if connection fails.
        """
        server = None
        try:
            # Create SMTP connection
            server = smtplib.SMTP(self.smtp_server, self.smtp_port)
            server.set_debuglevel(1)

            # Identify ourselves
            if not self.skip_hello:
                server.ehlo()

            # Handle TLS
            if self.use_tls:
                if server.has_extn("STARTTLS"):
                    server.starttls()
                    if not self.skip_hello:
                        server.ehlo()
                else:
                    logger.warning(
                        f"TLS requested but not supported by {self.smtp_server}"
                    )

            # Handle Authentication
            if self.require_auth:
                if server.has_extn("AUTH"):
                    if self.username and self.password:
                        server.login(self.username, self.password)
                    else:
                        logger.error("Auth required but credentials missing")
                        server.quit()
                        return None
                else:
                    logger.warning(
                        "Authentication requested but not supported by server"
                    )
                    if not self.use_tls:
                        logger.warning(
                            "Sending without authentication over non-TLS connection"
                        )

            return server

        except (smtplib.SMTPException, OSError) as e:
            logger.error(
                "SMTP Connection/Auth failed", error=str(e), server=self.smtp_server
            )
            if server:
                try:
                    server.quit()
                except smtplib.SMTPException:
                    pass
            return None

    async def send_email(
        self,
        sender: str,
        recipients: list[str],
        subject: str,
        body: str,
        html_body: str | None = None,
        cc: list[str] | None = None,
        bcc: list[str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> bool:
        """
        Send an email through the configured SMTP server.

        ``smtplib`` is blocking. Run on the event loop it froze every request
        and WebSocket on this worker for the whole SMTP round trip (seconds,
        more on a slow relay), which showed up as live-sync and messaging
        delivery stalls. The blocking part runs in a worker thread instead.
        """
        return await asyncio.to_thread(
            self._send_email_sync,
            sender,
            recipients,
            subject,
            body,
            html_body,
            cc,
            bcc,
            headers,
        )

    def _send_email_sync(
        self,
        sender: str,
        recipients: list[str],
        subject: str,
        body: str,
        html_body: str | None = None,
        cc: list[str] | None = None,
        bcc: list[str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> bool:
        # Create message container
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = sender
        msg["To"] = ", ".join(recipients)

        if cc:
            msg["Cc"] = ", ".join(cc)
        if headers:
            for key, value in headers.items():
                msg[key] = value

        # Note: BCC is not added to message headers (that reveals blind recipients),
        # but is used in the recipient list below.

        # Attach plain text and HTML parts
        msg.attach(MIMEText(body, "plain"))
        if html_body:
            msg.attach(MIMEText(html_body, "html"))

        server = None
        try:
            # Use the helper to connect
            server = self._connect_smtp()
            if not server:
                return False

            # Calculate all recipients for the envelope
            all_recipients = recipients.copy()
            if cc:
                all_recipients.extend(cc)
            if bcc:
                all_recipients.extend(bcc)

            # Send email
            server.sendmail(sender, all_recipients, msg.as_string())
            return True

        except (smtplib.SMTPException, OSError) as e:
            logger.error(
                "SMTP error occurred during send",
                error=str(e),
                sender=sender,
                # Use locals().get to avoid error if all_recipients wasn't defined yet
                recipients=locals().get("all_recipients", recipients),
            )
            return False

        finally:
            if server:
                try:
                    server.quit()
                except smtplib.SMTPException:
                    # Connection might already be closed
                    pass

    async def verify_email(
        self,
        recipient: str,
    ) -> bool:
        """Verify a recipient with RCPT TO, off the event loop (see ``send_email``)."""
        return await asyncio.to_thread(self._verify_email_sync, recipient)

    def _verify_email_sync(
        self,
        recipient: str,
    ) -> bool:
        """
        Verify if a recipient exists on the server (using RCPT TO).

        No-ops to True unless `email_verify_recipient_smtp` is set. The probe
        only carries information when talking to the recipient's own MX. Against
        a submission/relay host it answers for the domains that host is
        authorised to send FOR, so it says nothing about the recipient -- and a
        transient relay fault turns into a hard registration block for every
        user at once. See settings.email_verify_recipient_smtp.
        """
        from labnexus_server.settings import settings

        if not settings.email_verify_recipient_smtp:
            return True

        server = None
        try:
            # Use the helper to connect
            server = self._connect_smtp()
            if not server:
                return False

            # Transaction flow for verification
            # 1. MAIL FROM (Required before RCPT TO)
            # We use self.username or a dummy sender if username is None
            sender_address = self.username if self.username else "verify@example.com"

            code, resp = server.mail(sender_address)
            if code != 250:
                logger.warning(f"MAIL FROM failed: {code} {resp}")
                return False

            # 2. RCPT TO (Checks if the user exists)
            code, resp = server.rcpt(recipient)

            # 250 = OK, 251 = User not local but will forward. Both imply validity.
            if code in (250, 251):
                return True
            logger.info(f"Recipient verification failed: {code} {resp}")
            return False

        except (smtplib.SMTPException, OSError) as e:
            logger.error(
                "SMTP error occurred during verification",
                error=str(e),
                recipients=recipient,
            )
            return False

        finally:
            if server:
                try:
                    server.quit()
                except smtplib.SMTPException:
                    pass


@lru_cache
def get_email_sender() -> EmailSender | None:
    """
    Cached singleton EmailSender built from application settings.

    Returns None if email credentials are not configured.
    """
    from labnexus_server.settings import settings

    if not settings.email or not settings.email_password or not settings.email_server:
        return None
    return EmailSender(
        smtp_server=settings.email_server,
        smtp_port=settings.email_port,
        # Falls back to the From address so pre-existing single-account configs
        # (Gmail app password, where login and From are the same string) keep
        # working without a new variable.
        username=settings.email_username or settings.email,
        password=settings.email_password,
        use_tls=settings.email_use_tls,
    )
