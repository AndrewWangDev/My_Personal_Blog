/// <reference types="astro/client" />

declare namespace Cloudflare {
  interface Env {
    CRON_SECRET?: string;
    SESSION_SECRET?: string;
    TURNSTILE_SECRET_KEY?: string;
    RESEND_API_KEY?: string;
    GITHUB_CLIENT_ID?: string;
    GITHUB_CLIENT_SECRET?: string;
    PUBLIC_GOOGLE_CLIENT_ID?: string;
  }
}

interface ImportMetaEnv {
  readonly SESSION_SECRET?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
  readonly PUBLIC_GITHUB_CLIENT_ID?: string;
  readonly PUBLIC_GOOGLE_CLIENT_ID?: string;
}

declare namespace App {
  interface Locals {
    user?: {
      id: string;
      username: string;
      role: string;
      token_version?: number;
    };
  }
}
