import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import GithubProvider from "next-auth/providers/github";
import connectToDatabase from "@/lib/mongoose";
import User from "@/models/User";
import ActivityLog from "@/models/ActivityLog";
import SessionLog from "@/models/SessionLog";
import bcrypt from "bcrypt";
import { UAParser } from "ua-parser-js";
import { headers } from "next/headers";

function sanitizeImageUrl(img?: string | null): string {
  if (!img) return "";
  if ((img.startsWith("http://") || img.startsWith("https://")) && img.length < 500) return img;
  if (img.startsWith("data:image/") || img.length >= 500) return "/api/profile/avatar";
  return img.length < 500 ? img : "";
}

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({ clientId: process.env.GOOGLE_CLIENT_ID || "", clientSecret: process.env.GOOGLE_CLIENT_SECRET || "" }),
    GithubProvider({ clientId: process.env.GITHUB_ID || "", clientSecret: process.env.GITHUB_SECRET || "" }),
    CredentialsProvider({
      name: "Credentials",
      credentials: { email: { label: "Email", type: "email" }, password: { label: "Password", type: "password" }, twoFactorCode: { label: "2FA Code", type: "text" } },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) throw new Error("Invalid credentials");
        await connectToDatabase();
        const user = await User.findOne({ email: credentials.email.trim().toLowerCase() });
        if (!user || user.isActive === false || !user.password || user.isVerified === false) return null;
        if (!await bcrypt.compare(credentials.password, user.password)) return null;
        if (user.twoFactorEnabled) {
          const code = credentials.twoFactorCode?.trim();
          if (!code || !user.twoFactorCode) throw new Error("2FA_REQUIRED");
          if (user.twoFactorCode !== code || !user.twoFactorExpires || new Date() > user.twoFactorExpires) throw new Error("Invalid or expired 2FA code");
          user.twoFactorCode = undefined; user.twoFactorExpires = undefined; await user.save();
        }
        return { id: user._id.toString(), name: user.name, email: user.email, role: user.role };
      },
    }),
  ],
  session: { strategy: "jwt", maxAge: 3 * 60 * 60, updateAge: 30 * 60 },
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider === "google" || account?.provider === "github") {
        await connectToDatabase();
        if (!user.email) return false;
        const email = user.email.trim().toLowerCase();
        const existing = await User.findOne({ email });
        if (existing?.isActive === false) return false;
        const name = user.name || (profile && "login" in profile && typeof profile.login === "string" ? profile.login : undefined) || email.split("@")[0];
        if (!existing) await User.create({ name, email, role: "user", profilePicture: user.image || "", providers: [account.provider], isVerified: true });
        else if (!existing.providers.includes(account.provider)) { existing.providers.push(account.provider); existing.isVerified = true; await existing.save(); }
      }
      return true;
    },
    async jwt({ token, user, trigger }) {
      if (user) {
        await connectToDatabase();
        const dbUser = await User.findOne({ email: token.email?.trim().toLowerCase() });
        if (dbUser) {
          token.id = dbUser._id.toString(); token.role = dbUser.role; token.image = sanitizeImageUrl(dbUser.profilePicture);
          if (!user.sessionId) {
            try { const h = await headers(); const parser = new UAParser(h.get("user-agent") || ""); const log = await SessionLog.create({ userId: dbUser._id, device: parser.getResult().os.name || "Unknown Device", browser: parser.getResult().browser.name || "Unknown Browser", ip: h.get("x-forwarded-for") || "Unknown IP" }); token.sessionId = log._id.toString(); } catch {}
          } else token.sessionId = user.sessionId;
        }
      }
      if (trigger === "update") { await connectToDatabase(); const dbUser = await User.findById(token.id); if (dbUser) { token.image = sanitizeImageUrl(dbUser.profilePicture); token.name = dbUser.name; token.role = dbUser.role; } }
      if (token.sessionId) { await connectToDatabase(); const active = await SessionLog.findById(token.sessionId).select("userId").lean(); const activeUser = active ? await User.findById(active.userId).select("isActive").lean() : null; if (!activeUser || activeUser.isActive === false) return { ...token, error: "SessionRevoked" }; }
      return token;
    },
    async session({ session, token }) {
      if (token.error === "SessionRevoked") return { expires: session.expires, error: "SessionRevoked", user: null } as unknown as typeof session;
      if (session.user && token.id) { session.user.id = token.id; session.user.role = token.role === "admin" ? "admin" : "user"; session.user.sessionId = token.sessionId; session.user.image = typeof token.image === "string" ? token.image : null; }
      return session;
    },
  },
  events: { async signIn({ user }) { try { await connectToDatabase(); const dbUser = user.email ? await User.findOne({ email: user.email.trim().toLowerCase() }) : null; if (dbUser) await ActivityLog.create({ userId: dbUser._id, action: "Logged in", status: "Success", type: "success", ip: (await headers()).get("x-forwarded-for") || "Unknown IP" }); } catch {} } },
  pages: { signIn: "/signin" },
};
