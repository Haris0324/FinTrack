import Link from "next/link";

export const metadata = { title: "Terms of Service · FinTrack" };

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-12 text-sm leading-7 text-muted">
      <h1 className="text-2xl font-bold text-foreground">FinTrack Terms of Service</h1>
      <p>FinTrack is a final-year project that analyses Bitcoin news with FinBERT and XGBoost. By creating an account you agree to the points below.</p>
      <h2 className="text-base font-semibold text-foreground">1. Not financial advice</h2>
      <p>Sentiment scores, impact levels and price-direction predictions are statistical estimates that are often wrong. Nothing in FinTrack, including alerts, e-mails, push notifications and WhatsApp Channel posts, is investment advice.</p>
      <h2 className="text-base font-semibold text-foreground">2. Trading features</h2>
      <p>Wallet swaps are signed by your own wallet. Exchange trading sends orders to your Binance account using an API key you provide; you are responsible for every order you confirm, for exchange fees, and for complying with the exchange&apos;s terms and the laws of your country. Use the Binance Testnet to practise.</p>
      <h2 className="text-base font-semibold text-foreground">3. Your account</h2>
      <p>Keep your password and API keys secret. Only connect exchange keys without withdrawal permission. You can disconnect keys and delete your account at any time from Settings.</p>
      <h2 className="text-base font-semibold text-foreground">4. Availability</h2>
      <p>The service is provided as-is, without guarantees of uptime, data completeness or prediction accuracy.</p>
      <p>
        See also the <Link href="/privacy" className="text-primary hover:underline">Privacy Policy</Link>. <Link href="/signup" className="text-primary hover:underline">Back to sign up</Link>
      </p>
    </main>
  );
}
