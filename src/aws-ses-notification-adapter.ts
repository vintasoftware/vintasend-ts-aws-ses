import {
  type Attachment,
  SESv2Client,
  type SESv2ClientConfig,
  SendEmailCommand,
  type SendEmailCommandInput,
} from '@aws-sdk/client-sesv2';
import type {
  AnyDatabaseNotification,
  BaseEmailTemplateRenderer,
  BaseNotificationTypeConfig,
  EmailTemplate,
  JsonObject,
  StoredAttachment,
} from 'vintasend';
import { BaseNotificationAdapter, log, logCount, logError, logId } from 'vintasend';

export interface AwsSesConfig {
  /** Sender address. Must be a verified SES identity (address or domain). */
  fromEmail: string;
  /** Optional display name for the sender. Non-ASCII names are RFC 2047 encoded. */
  fromName?: string;
  /** Addresses replies should go to, if different from the sender. */
  replyToAddresses?: string[];
  /** SES configuration set used for event publishing (bounces, complaints, deliveries). */
  configurationSetName?: string;
  /** A preconfigured client. Takes precedence over `sesClientConfig`. */
  sesClient?: SESv2Client;
  /**
   * Options for the client the adapter creates when `sesClient` is not given. Credentials and
   * region fall back to the AWS SDK default provider chain (environment, shared config, IAM role).
   */
  sesClientConfig?: SESv2ClientConfig;
}

const CHARSET = 'UTF-8';

/**
 * Builds the `From` header value. SES rejects raw non-ASCII in the display name, so those names
 * are sent as an RFC 2047 encoded-word; ASCII names are quoted so commas, dots and the like are
 * not parsed as address syntax. Encoding also keeps CR/LF in a name from injecting headers.
 */
export function formatFromAddress(email: string, name?: string): string {
  if (!name) {
    return email;
  }
  if (/[^\x20-\x7e]/.test(name)) {
    return `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?= <${email}>`;
  }
  return `"${name.replace(/[\\"]/g, '\\$&')}" <${email}>`;
}

/**
 * AWS SDK errors carry the HTTP status in `$metadata.httpStatusCode` rather than in `status`.
 */
function awsHttpStatus(error: unknown): number | undefined {
  const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata
    ?.httpStatusCode;
  return typeof status === 'number' ? status : undefined;
}

/**
 * Email adapter that delivers through Amazon SES using the v2 `SendEmail` API.
 */
export class AwsSesNotificationAdapter<
  TemplateRenderer extends BaseEmailTemplateRenderer<Config>,
  Config extends BaseNotificationTypeConfig,
> extends BaseNotificationAdapter<TemplateRenderer, Config> {
  public key: string | null = 'aws-ses';
  private config: AwsSesConfig;
  private sesClient: SESv2Client;

  constructor(
    templateRenderer: TemplateRenderer,
    enqueueNotifications: boolean,
    config: AwsSesConfig,
  ) {
    super(templateRenderer, 'EMAIL', enqueueNotifications);
    this.config = config;
    this.sesClient = config.sesClient ?? new SESv2Client({ ...config.sesClientConfig });
  }

  get supportsAttachments(): boolean {
    return true;
  }

  /**
   * Returns what the renderer produced so the service can record which template version rendered
   * this notification. Nothing else reads it — the message is already sent by then.
   */
  async send(
    notification: AnyDatabaseNotification<Config>,
    context: JsonObject,
  ): Promise<EmailTemplate> {
    if (!this.backend) {
      throw new Error('Backend not injected');
    }

    const template = await this.templateRenderer.render(notification, context);

    if (!notification.id) {
      throw new Error('Notification ID is required');
    }

    const recipientEmail = await this.getRecipientEmail(notification);

    let attachments: Attachment[] | undefined;
    if (notification.attachments && notification.attachments.length > 0) {
      this.logger?.info(
        log`Preparing ${logCount(notification.attachments.length)} attachment(s) for notification ID ${logId(notification.id)}`,
      );
      attachments = await this.prepareAttachments(notification.attachments);
    }

    const input: SendEmailCommandInput = {
      FromEmailAddress: formatFromAddress(this.config.fromEmail, this.config.fromName),
      Destination: { ToAddresses: [recipientEmail] },
      Content: {
        Simple: {
          Subject: { Data: template.subject, Charset: CHARSET },
          Body: { Html: { Data: template.body, Charset: CHARSET } },
          ...(attachments ? { Attachments: attachments } : {}),
        },
      },
      ...(this.config.replyToAddresses?.length
        ? { ReplyToAddresses: this.config.replyToAddresses }
        : {}),
      ...(this.config.configurationSetName
        ? { ConfigurationSetName: this.config.configurationSetName }
        : {}),
    };

    let messageId: string | undefined;
    try {
      const result = await this.sesClient.send(new SendEmailCommand(input));
      messageId = result.MessageId;
    } catch (error) {
      // SES error messages quote the addresses they rejected (e.g. unverified identities), so only
      // the error name and HTTP status are logged.
      this.logger?.error(
        log`AWS SES failed to send email for notification ID ${logId(notification.id)}: ${logError(
          error,
          { status: awsHttpStatus(error) },
        )}`,
      );
      throw error;
    }

    this.logger?.info(
      log`Email sent for notification ID ${logId(notification.id)} with SES message ID ${logId(messageId)}`,
    );

    return template;
  }

  protected async prepareAttachments(attachments: StoredAttachment[]): Promise<Attachment[]> {
    return Promise.all(
      attachments.map(async (att) => {
        try {
          const content = await att.file.read();
          return {
            RawContent: new Uint8Array(content),
            FileName: att.filename,
            ContentType: att.contentType,
            ContentDisposition: 'ATTACHMENT',
            ContentTransferEncoding: 'BASE64',
          } satisfies Attachment;
        } catch (error) {
          this.logger?.error(
            log`Failed to prepare attachment ${logId(att.id)}: ${logError(error)}`,
          );
          throw error;
        }
      }),
    );
  }
}

export class AwsSesNotificationAdapterFactory<Config extends BaseNotificationTypeConfig> {
  create<TemplateRenderer extends BaseEmailTemplateRenderer<Config>>(
    templateRenderer: TemplateRenderer,
    enqueueNotifications: boolean,
    config: AwsSesConfig,
  ): AwsSesNotificationAdapter<TemplateRenderer, Config> {
    return new AwsSesNotificationAdapter<TemplateRenderer, Config>(
      templateRenderer,
      enqueueNotifications,
      config,
    );
  }
}
