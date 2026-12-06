import Link from "next/link";

export const metadata = { title: "Privacy Policy · FinTrack" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-12 text-sm leading-7 text-muted">
      <h1 className="text-2xl font-bold text-foreground">FinTrack Privacy Policy</h1>
      <h2 className="text-base font-semibold text-foreground">What we store</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Account data: name, e-mail, hashed password, optional profile photo, company and position.</li>
        <li>Phone number (optional) and whether it was verified, used only to unlock the WhatsApp Channel feature.</li>
        <li>Notification preferences, alert history, and browser push subscription endpoints.</li>
        <li>Exchange API keys you connect, encrypted with AES-256-GCM. The secret is never shown again or sent to the browser.</li>
        <li>A log of orders placed through FinTrack and account activity (sign-ins, setting changes) for security.</li>
      </ul>
      <h2 className="text-base font-semibold text-foreground">Who receives data</h2>
      <p>E-mails are sent through our SMTP provider; push notifications through your browser vendor&apos;s push service; WhatsApp verification codes and Channel posts through our WhatsApp API provider; exchange requests go directly to Binance. We do not sell personal data.</p>
      <h2 className="text-base font-semibold text-foreground">Your choices</h2>
      <p>Turn any notification channel off in Settings, disconnect exchange keys on the Exchange Account page, or delete your account from Settings → Profile.</p>
      <p>
        <Link href="/terms" className="text-primary hover:underline">Terms of Service</Link> · <Link href="/signup" className="text-primary hover:underline">Back to sign up</Link>
      </p>
    </main>
  );
}
