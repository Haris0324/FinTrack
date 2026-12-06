"use client";

import Link from "next/link";
import AuthLayout from "@/components/layout/AuthLayout";
import { Eye, EyeOff, Mail, User, Lock, ShieldCheck, AlertCircle, Phone } from "lucide-react";
import PasswordStrengthIndicator from "@/components/auth/PasswordStrengthIndicator";
import { signIn } from "next-auth/react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { motion } from "framer-motion";

export default function SignUp() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isPasswordStrong, setIsPasswordStrong] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [errors, setErrors] = useState<{
    name?: string;
    email?: string;
    phone?: string;
    password?: string;
    confirmPassword?: string;
    terms?: string;
  }>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const newErrors: {
      name?: string;
      email?: string;
      phone?: string;
      password?: string;
      confirmPassword?: string;
      terms?: string;
    } = {};

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!name.trim()) {
      newErrors.name = "Full name is required.";
    } else if (name.trim().length < 2) {
      newErrors.name = "Full name must be at least 2 characters.";
    }

    if (!email.trim()) {
      newErrors.email = "Email address is required.";
    } else if (!emailRegex.test(email.trim())) {
      newErrors.email = "Please enter a valid email address (e.g. name@domain.com).";
    }

    if (!password) {
      newErrors.password = "Password is required.";
    } else if (password.length < 6) {
      newErrors.password = "Password must be at least 6 characters.";
    } else if (!isPasswordStrong) {
      newErrors.password = "Password must meet all strength criteria below.";
    }

    if (!confirmPassword) {
      newErrors.confirmPassword = "Please confirm your password.";
    } else if (password !== confirmPassword) {
      newErrors.confirmPassword = "Passwords do not match.";
    }

    if (!termsAccepted) {
      newErrors.terms = "You must agree to the Terms of Service and Privacy Policy.";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setErrors({});
    setLoading(true);

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          email,
          phone: phone.trim(),
          password,
        }),
      });

      const data = await res.json();

      if (res.ok) {
        toast.success(data.message || "Account created! Please check your email.");
        setTimeout(() => router.push("/signin"), 3000);
      } else {
        toast.error(data.message || "An error occurred");
      }
    } catch (err) {
      toast.error("Failed to register. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const features = [
    {
      title: "Real-time News Analysis",
      description: "Curated crypto and financial feeds with AI sentiment detection",
    },
    {
      title: "ML-Powered Predictions",
      description: "3-hour BTC direction predictions with a public, verified track record",
    },
    {
      title: "Instant Alerts",
      description: "Get notified before major market movements",
    },
    {
      title: "Historical Pattern Matching",
      description: "Learn from 5 years of market data",
    },
  ];

  return (
    <AuthLayout
      title="Start Your Journey to Smarter Trading"
      subtitle="Join thousands of traders using AI-powered sentiment analysis to make informed Bitcoin investment decisions."
      features={features}
    >
      <motion.div
        initial={{ opacity: 0, x: -20 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.6 }}
      >
        <h2 className="text-3xl font-bold text-foreground mb-2">Create your <span className="text-gradient">Fintrack</span> account</h2>
        <p className="text-sm text-muted mb-8">Start tracking Bitcoin sentiment today</p>

        <form className="space-y-4" onSubmit={handleSubmit} noValidate>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">Full Name</label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
                }}
                placeholder="Enter your full name"
                className={`w-full bg-background border ${
                  errors.name ? 'border-rose-500/70 focus:border-rose-500 ring-1 ring-rose-500/20' : 'border-card-border focus:border-primary'
                } rounded-lg py-2.5 pl-10 pr-4 text-sm focus:outline-none transition-colors`}
              />
            </div>
            {errors.name && (
              <p className="text-xs text-rose-400 flex items-center gap-1.5 mt-1 font-medium animate-in fade-in duration-200">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{errors.name}</span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">Email Address</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                }}
                placeholder="Enter your email"
                className={`w-full bg-background border ${
                  errors.email ? 'border-rose-500/70 focus:border-rose-500 ring-1 ring-rose-500/20' : 'border-card-border focus:border-primary'
                } rounded-lg py-2.5 pl-10 pr-4 text-sm focus:outline-none transition-colors`}
              />
            </div>
            {errors.email && (
              <p className="text-xs text-rose-400 flex items-center gap-1.5 mt-1 font-medium animate-in fade-in duration-200">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{errors.email}</span>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-foreground">WhatsApp Phone Number <span className="text-muted font-normal">(Optional)</span></label>
              <span className="text-[10px] text-emerald-500 font-medium">Unlocks WhatsApp Channel</span>
            </div>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                type="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }));
                }}
                placeholder="+92 300 1234567 (optional)"
                className="w-full bg-background border border-card-border focus:border-primary rounded-lg py-2.5 pl-10 pr-4 text-sm focus:outline-none transition-colors"
              />
            </div>
            <p className="text-[10px] text-muted">Must be an active WhatsApp number to join FinTrack&apos;s official BTC predictions channel.</p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
                }}
                placeholder="Create a password"
                className={`w-full bg-background border ${
                  errors.password ? 'border-rose-500/70 focus:border-rose-500 ring-1 ring-rose-500/20' : 'border-card-border focus:border-primary'
                } rounded-lg py-2.5 pl-10 pr-10 text-sm focus:outline-none transition-colors`}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-foreground focus:outline-none z-10 p-2"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="w-4 h-4 pointer-events-none" /> : <Eye className="w-4 h-4 pointer-events-none" />}
              </button>
            </div>
            {errors.password && (
              <p className="text-xs text-rose-400 flex items-center gap-1.5 mt-1 font-medium animate-in fade-in duration-200">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{errors.password}</span>
              </p>
            )}
            <PasswordStrengthIndicator 
              password={password} 
              onValidationChange={setIsPasswordStrong} 
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">Confirm Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                type={showConfirmPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errors.confirmPassword) setErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                }}
                placeholder="Confirm your password"
                className={`w-full bg-background border ${
                  errors.confirmPassword ? 'border-rose-500/70 focus:border-rose-500 ring-1 ring-rose-500/20' : 'border-card-border focus:border-primary'
                } rounded-lg py-2.5 pl-10 pr-10 text-sm focus:outline-none transition-colors`}
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-foreground focus:outline-none z-10 p-2"
                aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4 pointer-events-none" /> : <Eye className="w-4 h-4 pointer-events-none" />}
              </button>
            </div>
            {errors.confirmPassword && (
              <p className="text-xs text-rose-400 flex items-center gap-1.5 mt-1 font-medium animate-in fade-in duration-200">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{errors.confirmPassword}</span>
              </p>
            )}
          </div>

          <div className="pt-2">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="terms"
                checked={termsAccepted}
                onChange={(e) => {
                  setTermsAccepted(e.target.checked);
                  if (errors.terms) setErrors((prev) => ({ ...prev, terms: undefined }));
                }}
                className={`w-4 h-4 rounded border-card-border bg-background accent-primary ${
                  errors.terms ? 'ring-1 ring-rose-500' : ''
                }`}
              />
              <label htmlFor="terms" className="text-xs text-muted">
                I agree to Fintrack's <Link href="/terms" target="_blank" className="text-primary hover:underline">Terms of Service</Link> and <Link href="/privacy" target="_blank" className="text-primary hover:underline">Privacy Policy</Link>
              </label>
            </div>
            {errors.terms && (
              <p className="text-xs text-rose-400 flex items-center gap-1.5 mt-1.5 font-medium animate-in fade-in duration-200">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                <span>{errors.terms}</span>
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium rounded-lg py-3 mt-4 transition-colors cursor-pointer"
          >
            {loading ? "Creating Account..." : "Create Account"}
          </button>
        </form>

        <div className="mt-8 relative flex items-center justify-center">
          <div className="absolute w-full border-t border-card-border"></div>
          <span className="relative bg-background px-4 text-xs text-muted">Or sign up with</span>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4">
          <button type="button" onClick={() => signIn("google", { callbackUrl: "/dashboard" })} className="flex items-center justify-center gap-2 py-2.5 border border-card-border bg-card rounded-lg hover:bg-card-border text-foreground transition-colors text-sm font-medium cursor-pointer">
            Google
          </button>
          <button type="button" onClick={() => signIn("github", { callbackUrl: "/dashboard" })} className="flex items-center justify-center gap-2 py-2.5 border border-card-border bg-card rounded-lg hover:bg-card-border text-foreground transition-colors text-sm font-medium cursor-pointer">
            GitHub
          </button>
        </div>

        <p className="mt-8 text-center text-xs text-muted">
          Already have an account? <Link href="/signin" className="text-primary hover:underline font-medium">Sign in</Link>
        </p>
      </motion.div>
    </AuthLayout>
  );
}
