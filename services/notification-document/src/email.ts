// Email providers: an in-memory mock (used locally and in tests) and a tiny SMTP adapter via nodemailer.
import nodemailer, { type Transporter } from 'nodemailer';

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export class MockEmailProvider implements EmailProvider {
  readonly sent: EmailMessage[] = [];
  /** Number of upcoming send() calls that should fail (for tests). */
  failNext = 0;

  async send(message: EmailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('mock email provider failure');
    }
    this.sent.push(message);
  }
}

export class SmtpEmailProvider implements EmailProvider {
  private readonly transport: Transporter;

  constructor(smtpUrl: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail(message);
  }
}
