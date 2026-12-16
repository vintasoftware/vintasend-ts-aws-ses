import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type {
  AttachmentFile,
  BaseEmailTemplateRenderer,
  BaseNotificationBackend,
  DatabaseNotification,
  DatabaseOneOffNotification,
  StoredAttachment,
} from 'vintasend';
import { logMessageMatching, renderLogMessage } from 'vintasend';
import { beforeEach, describe, expect, it, type Mocked, vi } from 'vitest';
import {
  type AwsSesConfig,
  AwsSesNotificationAdapter,
  AwsSesNotificationAdapterFactory,
  formatFromAddress,
} from '../index';

describe('AwsSesNotificationAdapter', () => {
  const mockSend = vi.fn();
  const mockSesClient = { send: mockSend } as unknown as SESv2Client;

  const mockTemplateRenderer = {
    render: vi.fn(),
    renderFromTemplateContent: vi.fn(),
  } as Mocked<BaseEmailTemplateRenderer<any>>;

  const mockBackend: Mocked<BaseNotificationBackend<any>> = {
    persistNotification: vi.fn(),
    persistNotificationUpdate: vi.fn(),
    getAllFutureNotifications: vi.fn(),
    getAllFutureNotificationsFromUser: vi.fn(),
    getFutureNotificationsFromUser: vi.fn(),
    getFutureNotifications: vi.fn(),
    getAllPendingNotifications: vi.fn(),
    getPendingNotifications: vi.fn(),
    getNotification: vi.fn(),
    markAsRead: vi.fn(),
    filterAllInAppUnreadNotifications: vi.fn(),
    cancelNotification: vi.fn(),
    markAsSent: vi.fn(),
    markAsFailed: vi.fn(),
    storeAdapterAndContextUsed: vi.fn(),
    getUserEmailFromNotification: vi.fn(),
    filterInAppUnreadNotifications: vi.fn(),
    bulkPersistNotifications: vi.fn(),
    getAllNotifications: vi.fn(),
    getNotifications: vi.fn(),
    persistOneOffNotification: vi.fn(),
    persistOneOffNotificationUpdate: vi.fn(),
    getOneOffNotification: vi.fn(),
    getAllOneOffNotifications: vi.fn(),
    getOneOffNotifications: vi.fn(),
    getAttachmentFile: vi.fn(),
    deleteAttachmentFile: vi.fn(),
    getOrphanedAttachmentFiles: vi.fn(),
    getAttachments: vi.fn(),
    deleteNotificationAttachment: vi.fn(),
    findAttachmentFileByChecksum: vi.fn(),
    filterNotifications: vi.fn(),
  };

  const renderedTemplate = { subject: 'Test Subject', body: '<p>Test Body</p>' };

  let mockNotification: DatabaseNotification<any>;
  let config: AwsSesConfig;

  function createAdapter(overrides: Partial<AwsSesConfig> = {}) {
    const adapter = new AwsSesNotificationAdapterFactory().create(mockTemplateRenderer, false, {
      ...config,
      ...overrides,
    });
    adapter.injectBackend(mockBackend);
    return adapter;
  }

  function sentInput() {
    expect(mockSend).toHaveBeenCalledTimes(1);
    const command = mockSend.mock.calls[0][0];
    expect(command).toBeInstanceOf(SendEmailCommand);
    return command.input;
  }

  function createStoredAttachment(
    id: string,
    filename: string,
    contentType: string,
    content: Buffer,
  ): StoredAttachment {
    const file: AttachmentFile = {
      read: vi.fn().mockResolvedValue(content),
      stream: vi.fn(),
      url: vi.fn(),
      delete: vi.fn(),
    };
    return {
      id,
      fileId: `file-${id}`,
      filename,
      contentType,
      size: content.length,
      checksum: 'checksum',
      createdAt: new Date(),
      file,
      storageMetadata: {},
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockSend.mockResolvedValue({ MessageId: 'ses-message-1' });
    mockTemplateRenderer.render.mockResolvedValue(renderedTemplate);
    mockBackend.getUserEmailFromNotification.mockResolvedValue('user@example.com');

    config = {
      fromEmail: 'noreply@example.com',
      fromName: 'Example App',
      sesClient: mockSesClient,
    };

    mockNotification = {
      id: '123',
      notificationType: 'EMAIL' as const,
      contextName: 'testContext',
      contextParameters: {},
      userId: '456',
      title: 'Test Notification',
      bodyTemplate: '/path/to/template',
      subjectTemplate: '/path/to/subject',
      extraParams: {},
      tenant: null,
      contextUsed: null,
      adapterUsed: null,
      status: 'PENDING_SEND' as const,
      sentAt: null,
      readAt: null,
      gitCommitSha: null,
      sendAfter: new Date(),
    };
  });

  describe('initialization', () => {
    it('should initialize with expected properties', () => {
      const adapter = createAdapter();

      expect(adapter).toBeInstanceOf(AwsSesNotificationAdapter);
      expect(adapter.notificationType).toBe('EMAIL');
      expect(adapter.key).toBe('aws-ses');
      expect(adapter.enqueueNotifications).toBe(false);
      expect(adapter.supportsAttachments).toBe(true);
    });

    it('should create its own SES client from sesClientConfig when none is given', async () => {
      const adapter = createAdapter({
        sesClient: undefined,
        sesClientConfig: { region: 'eu-west-1' },
      });

      const client = (adapter as unknown as { sesClient: SESv2Client }).sesClient;
      expect(client).toBeInstanceOf(SESv2Client);
      await expect(client.config.region()).resolves.toBe('eu-west-1');
    });
  });

  describe('send', () => {
    it('should send an HTML email through SES and return the rendered template', async () => {
      const adapter = createAdapter();
      const context = { foo: 'bar' };

      await expect(adapter.send(mockNotification, context)).resolves.toEqual(renderedTemplate);

      expect(mockTemplateRenderer.render).toHaveBeenCalledWith(mockNotification, context);
      expect(mockBackend.getUserEmailFromNotification).toHaveBeenCalledWith('123');
      expect(sentInput()).toEqual({
        FromEmailAddress: '"Example App" <noreply@example.com>',
        Destination: { ToAddresses: ['user@example.com'] },
        Content: {
          Simple: {
            Subject: { Data: 'Test Subject', Charset: 'UTF-8' },
            Body: { Html: { Data: '<p>Test Body</p>', Charset: 'UTF-8' } },
          },
        },
      });
    });

    it('should use the bare address when fromName is not set', async () => {
      const adapter = createAdapter({ fromName: undefined });

      await adapter.send(mockNotification, {});

      expect(sentInput().FromEmailAddress).toBe('noreply@example.com');
    });

    it('should pass reply-to addresses and configuration set when configured', async () => {
      const adapter = createAdapter({
        replyToAddresses: ['support@example.com'],
        configurationSetName: 'transactional',
      });

      await adapter.send(mockNotification, {});

      const input = sentInput();
      expect(input.ReplyToAddresses).toEqual(['support@example.com']);
      expect(input.ConfigurationSetName).toBe('transactional');
    });

    it('should omit reply-to when the list is empty', async () => {
      const adapter = createAdapter({ replyToAddresses: [] });

      await adapter.send(mockNotification, {});

      expect(sentInput()).not.toHaveProperty('ReplyToAddresses');
    });

    it('should throw if backend is not injected', async () => {
      const adapter = new AwsSesNotificationAdapterFactory().create(
        mockTemplateRenderer,
        false,
        config,
      );

      await expect(adapter.send(mockNotification, {})).rejects.toThrow('Backend not injected');
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('should throw if notification ID is missing', async () => {
      const adapter = createAdapter();
      mockNotification.id = undefined;

      await expect(adapter.send(mockNotification, {})).rejects.toThrow(
        'Notification ID is required',
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('should throw if user email is not found', async () => {
      const adapter = createAdapter();
      mockBackend.getUserEmailFromNotification.mockResolvedValue(undefined);

      await expect(adapter.send(mockNotification, {})).rejects.toThrow(
        'User email not found for notification 123',
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('should log the SES message ID on success', async () => {
      const adapter = createAdapter();
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      adapter.injectLogger(logger);

      await adapter.send(mockNotification, {});

      expect(logger.info).toHaveBeenCalledWith(
        logMessageMatching('Email sent for notification ID 123 with SES message ID ses-message-1'),
      );
    });

    it('should log an SES failure by id, error name and status only', async () => {
      const adapter = createAdapter();
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      adapter.injectLogger(logger);
      mockTemplateRenderer.render.mockResolvedValue({
        subject: 'Lab results for Jane Synthetic',
        body: '<p>Hello Jane Synthetic</p>',
      });
      mockBackend.getUserEmailFromNotification.mockResolvedValue('jane.synthetic@example.com');
      const sesError = Object.assign(
        new Error(
          'Email address is not verified. The following identities failed the check: jane.synthetic@example.com',
        ),
        { name: 'MessageRejected', $metadata: { httpStatusCode: 400 } },
      );
      mockSend.mockRejectedValue(sesError);

      await expect(adapter.send(mockNotification, { name: 'Jane Synthetic' })).rejects.toBe(
        sesError,
      );

      expect(logger.error).toHaveBeenCalledWith(
        logMessageMatching(
          'AWS SES failed to send email for notification ID 123: MessageRejected (status 400)',
        ),
      );
      const lines = [
        ...logger.info.mock.calls,
        ...logger.warn.mock.calls,
        ...logger.error.mock.calls,
      ]
        .map(([message]) => renderLogMessage(message))
        .join('\n');
      expect(lines).not.toContain('Jane Synthetic');
      expect(lines).not.toContain('jane.synthetic@example.com');
    });
  });

  describe('attachments', () => {
    it('should send attachments as SES attachments', async () => {
      const adapter = createAdapter();
      const pdf = Buffer.from('%PDF-1.4 synthetic');
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      mockNotification.attachments = [
        createStoredAttachment('att-1', 'invoice.pdf', 'application/pdf', pdf),
        createStoredAttachment('att-2', 'logo.png', 'image/png', png),
      ];

      await adapter.send(mockNotification, {});

      const attachments = sentInput().Content.Simple.Attachments;
      expect(attachments).toHaveLength(2);
      expect(attachments[0]).toEqual({
        RawContent: new Uint8Array(pdf),
        FileName: 'invoice.pdf',
        ContentType: 'application/pdf',
        ContentDisposition: 'ATTACHMENT',
        ContentTransferEncoding: 'BASE64',
      });
      expect(attachments[1].FileName).toBe('logo.png');
      expect(Buffer.from(attachments[1].RawContent)).toEqual(png);
    });

    it('should omit Attachments when the notification has none', async () => {
      const adapter = createAdapter();
      mockNotification.attachments = [];

      await adapter.send(mockNotification, {});

      expect(sentInput().Content.Simple).not.toHaveProperty('Attachments');
    });

    it('should not send and should log by id when an attachment cannot be read', async () => {
      const adapter = createAdapter();
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      adapter.injectLogger(logger);
      const attachment = createStoredAttachment(
        'att-1',
        'jane-synthetic-results.pdf',
        'application/pdf',
        Buffer.from(''),
      );
      vi.mocked(attachment.file.read).mockRejectedValue(new Error('NoSuchKey: some/key'));
      mockNotification.attachments = [attachment];

      await expect(adapter.send(mockNotification, {})).rejects.toThrow('NoSuchKey');

      expect(mockSend).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        logMessageMatching('Failed to prepare attachment att-1: Error'),
      );
    });
  });

  describe('one-off notifications', () => {
    it('should send to the one-off address without asking the backend', async () => {
      const adapter = createAdapter();
      const oneOff: DatabaseOneOffNotification<any> = {
        id: 'one-off-1',
        emailOrPhone: 'oneoff@example.com',
        firstName: 'John',
        lastName: 'Doe',
        notificationType: 'EMAIL' as const,
        contextName: 'testContext',
        contextParameters: {},
        title: 'One-off notification',
        bodyTemplate: '/path/to/template',
        subjectTemplate: '/path/to/subject',
        extraParams: {},
        tenant: null,
        contextUsed: null,
        adapterUsed: null,
        status: 'PENDING_SEND' as const,
        sentAt: null,
        readAt: null,
        gitCommitSha: null,
        sendAfter: new Date(),
      };

      await adapter.send(oneOff, {});

      expect(mockBackend.getUserEmailFromNotification).not.toHaveBeenCalled();
      expect(sentInput().Destination).toEqual({ ToAddresses: ['oneoff@example.com'] });
    });
  });
});

describe('formatFromAddress', () => {
  it('returns the bare address without a name', () => {
    expect(formatFromAddress('noreply@example.com')).toBe('noreply@example.com');
    expect(formatFromAddress('noreply@example.com', '')).toBe('noreply@example.com');
  });

  it('quotes ASCII names and escapes quotes and backslashes', () => {
    expect(formatFromAddress('a@example.com', 'Acme, Inc.')).toBe('"Acme, Inc." <a@example.com>');
    expect(formatFromAddress('a@example.com', 'The "Best" \\ App')).toBe(
      '"The \\"Best\\" \\\\ App" <a@example.com>',
    );
  });

  it('encodes non-ASCII names as an RFC 2047 encoded-word', () => {
    const encoded = Buffer.from('Clínica São João', 'utf8').toString('base64');
    expect(formatFromAddress('a@example.com', 'Clínica São João')).toBe(
      `=?UTF-8?B?${encoded}?= <a@example.com>`,
    );
  });

  it('encodes names containing line breaks so they cannot inject headers', () => {
    const result = formatFromAddress('a@example.com', 'App\r\nBcc: victim@example.com');
    expect(result).not.toMatch(/[\r\n]/);
    expect(result.startsWith('=?UTF-8?B?')).toBe(true);
  });
});
