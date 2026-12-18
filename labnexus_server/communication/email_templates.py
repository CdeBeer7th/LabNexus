"""Shared HTML layout for transactional emails (password reset, verify, etc.).

Email clients (Outlook in particular) don't reliably support external or
even embedded stylesheets, flexbox, or grid, so this uses a table-based
layout with styles inlined directly on each element rather than relying on
a <style> block. Colors are plain hex, matching the app's actual shadcn
"neutral" theme (near-black primary, not an arbitrary brand blue) rather
than the oklch() tokens used in the frontend, which email clients can't
parse at all.
"""

from html import escape

_INK = "#18181b"  # zinc-900 — matches --primary in the frontend's light theme
_MUTED = "#71717a"  # zinc-500
_BORDER = "#e4e4e7"  # zinc-200
_PAGE_BG = "#f4f4f5"  # zinc-100
_CARD_BG = "#ffffff"

_FONT_STACK = (
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, "
    "Arial, sans-serif"
)


def render_email(
    *,
    preheader: str,
    heading: str,
    body_html: str,
    button_label: str | None = None,
    button_url: str | None = None,
    footer_note: str | None = None,
) -> str:
    """Render a branded transactional-email HTML document.

    :param preheader: Short hidden preview text shown next to the subject
        line in most inboxes (not rendered in the body itself).
    :param heading: Main heading shown below the LabNexus banner.
    :param body_html: Pre-escaped/trusted HTML for the message body — the
        caller is responsible for escaping any user-controlled values
        interpolated into it (e.g. via `html.escape`).
    :param button_label: Optional call-to-action button text.
    :param button_url: Optional call-to-action button target — the raw URL
        is always also rendered as plain text below the button, since some
        email clients/security scanners strip href attributes or images.
    :param footer_note: Optional extra line shown in the muted footer,
        below the standard "if you didn't request this" disclaimer.
    """
    button_html = ""
    if button_label and button_url:
        safe_url = escape(button_url, quote=True)
        button_html = f"""
        <tr>
          <td style="padding: 8px 0 24px 0;">
            <table role="presentation" cellpadding="0" cellspacing="0"
                   border="0">
              <tr>
                <td style="border-radius: 6px; background-color: {_INK};">
                  <a href="{safe_url}"
                     style="display: inline-block; padding: 12px 28px;
                            font-family: {_FONT_STACK}; font-size: 15px;
                            font-weight: 600; color: #ffffff;
                            text-decoration: none; border-radius: 6px;">
                    {escape(button_label)}
                  </a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding-bottom: 24px; font-family: {_FONT_STACK};
                     font-size: 13px; color: {_MUTED};">
            Or copy and paste this link into your browser:<br />
            <a href="{safe_url}"
               style="color: {_MUTED}; word-break: break-all;">{safe_url}</a>
          </td>
        </tr>
        """

    footer_lines = "If you didn't request this, you can safely ignore this email."
    if footer_note:
        footer_lines += f"<br />{escape(footer_note)}"

    return f"""\
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{escape(heading)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: {_PAGE_BG};">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0;">
    {escape(preheader)}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
         border="0" style="background-color: {_PAGE_BG};">
    <tr>
      <td align="center" style="padding: 32px 16px;">
        <table role="presentation" width="480" cellpadding="0"
               cellspacing="0" border="0"
               style="width: 100%; max-width: 480px;
                      background-color: {_CARD_BG};
                      border: 1px solid {_BORDER}; border-radius: 12px;
                      overflow: hidden;">
          <tr>
            <td style="background-color: {_INK}; padding: 20px 32px;">
              <span style="font-family: {_FONT_STACK}; font-size: 18px;
                           font-weight: 700; color: #ffffff;
                           letter-spacing: -0.01em;">
                🔬 LabNexus
              </span>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px;">
              <table role="presentation" width="100%" cellpadding="0"
                     cellspacing="0" border="0">
                <tr>
                  <td style="padding-bottom: 12px; font-family: {_FONT_STACK};
                             font-size: 20px; font-weight: 600; color: {_INK};">
                    {escape(heading)}
                  </td>
                </tr>
                <tr>
                  <td style="padding-bottom: 20px; font-family: {_FONT_STACK};
                             font-size: 15px; line-height: 1.6; color: {_INK};">
                    {body_html}
                  </td>
                </tr>
                {button_html}
                <tr>
                  <td style="border-top: 1px solid {_BORDER}; padding-top: 16px;
                             font-family: {_FONT_STACK}; font-size: 12px;
                             line-height: 1.6; color: {_MUTED};">
                    {footer_lines}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
"""
