/**
 * SMS gateway. Uses Africa's Talking when AT_USERNAME and AT_API_KEY are set;
 * otherwise messages are only recorded as "queued" in sms_log (nothing leaves the server).
 */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  if (/^\+\d{9,15}$/.test(digits)) return digits;
  if (/^0[17]\d{8}$/.test(digits)) return `+254${digits.slice(1)}`;
  if (/^254[17]\d{8}$/.test(digits)) return `+${digits}`;
  if (/^[17]\d{8}$/.test(digits)) return `+254${digits}`;
  return null;
}

export const smsConfigured = () => Boolean(process.env.AT_USERNAME && process.env.AT_API_KEY);

export async function sendSms(phone: string, message: string): Promise<{ status: "queued" | "sent" | "failed"; response: string }> {
  if (!smsConfigured()) return { status: "queued", response: "SMS gateway not configured" };
  const base = process.env.AT_BASE_URL || "https://api.africastalking.com";
  const body = new URLSearchParams({ username: process.env.AT_USERNAME!, to: phone, message });
  if (process.env.AT_SENDER_ID) body.set("from", process.env.AT_SENDER_ID);
  try {
    const response = await fetch(`${base}/version1/messaging`, {
      method: "POST",
      headers: {
        apiKey: process.env.AT_API_KEY!,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) return { status: "failed", response: `HTTP ${response.status}: ${text}`.slice(0, 500) };
    let delivered = false;
    try {
      const data = JSON.parse(text) as { SMSMessageData?: { Recipients?: { status?: string; statusCode?: number }[] } };
      const recipient = data.SMSMessageData?.Recipients?.[0];
      delivered = recipient?.status === "Success" || (recipient?.statusCode !== undefined && recipient.statusCode >= 100 && recipient.statusCode <= 102);
    } catch {
      delivered = false;
    }
    return { status: delivered ? "sent" : "failed", response: text.slice(0, 500) };
  } catch (error) {
    return { status: "failed", response: error instanceof Error ? error.message : "SMS request failed" };
  }
}
