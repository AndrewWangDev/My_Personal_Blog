/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

declare namespace Cloudflare {
  interface Env {
    CRON_SECRET?: string;
  }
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
