# VintaSend AWS SES Adapter

A VintaSend email notification adapter that delivers through [Amazon SES](https://aws.amazon.com/ses/) using the SES v2 `SendEmail` API, with attachment support.

## Installation

```bash
npm install vintasend-aws-ses
```

`@aws-sdk/client-sesv2` is installed as a dependency.

## Configuration

```typescript
import { AwsSesNotificationAdapterFactory } from 'vintasend-aws-ses';

const adapter = new AwsSesNotificationAdapterFactory().create(
  templateRenderer,
  false, // enqueueNotifications
  {
    fromEmail: 'noreply@example.com',
    fromName: 'My App', // optional
    sesClientConfig: { region: 'us-east-1' },
  },
);
```

### Configuration Options

```typescript
interface AwsSesConfig {
  fromEmail: string;              // Sender address; must be a verified SES identity
  fromName?: string;              // Optional sender display name
  replyToAddresses?: string[];    // Optional Reply-To addresses
  configurationSetName?: string;  // Optional SES configuration set (event publishing, IP pools)
  sesClient?: SESv2Client;        // Optional preconfigured client (takes precedence)
  sesClientConfig?: SESv2ClientConfig; // Options for the client the adapter creates
}
```

Pass `sesClient` to share one client across your application or to plug in custom middleware; otherwise the adapter creates its own from `sesClientConfig`.

### Credentials

The adapter never takes access keys directly. When it creates the client, credentials and region come from the [AWS SDK default provider chain](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html): environment variables, shared config files, or the IAM role of the ECS task, Lambda function or EC2 instance. Prefer an IAM role in deployed environments.

The minimum IAM permission is `ses:SendEmail`, scoped to the sending identity (and configuration set, if used):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ses:SendEmail",
      "Resource": [
        "arn:aws:ses:us-east-1:123456789012:identity/example.com",
        "arn:aws:ses:us-east-1:123456789012:configuration-set/transactional"
      ]
    }
  ]
}
```

### SES account setup

- Verify the sender identity (the `fromEmail` address or its domain) in the region you send from.
- New SES accounts start in the sandbox, where every recipient must also be verified. Request production access before sending to real users.
- Recipient addresses with non-ASCII domains must be converted to punycode before they reach SES.

## Usage

### Basic Email

```typescript
await notificationService.createNotification({
  userId: '123',
  notificationType: 'EMAIL',
  contextName: 'welcome',
  contextParameters: { firstName: 'John' },
  title: 'Welcome!',
  bodyTemplate: '/templates/welcome.pug',
  subjectTemplate: '/templates/subjects/welcome.pug',
  sendAfter: new Date(),
});
```

### Email with Attachments

```typescript
import { readFile } from 'fs/promises';

await notificationService.createNotification({
  userId: '123',
  notificationType: 'EMAIL',
  contextName: 'invoice',
  contextParameters: { invoiceNumber: 'INV-001' },
  title: 'Your invoice',
  bodyTemplate: '/templates/invoice.pug',
  subjectTemplate: '/templates/subjects/invoice.pug',
  sendAfter: new Date(),
  attachments: [
    {
      file: await readFile('./invoice.pdf'),
      filename: 'invoice.pdf',
      contentType: 'application/pdf',
    },
  ],
});
```

Attachments are sent through the SES v2 `Attachments` field of a simple message. SES rejects [some file types](https://docs.aws.amazon.com/ses/latest/dg/mime-types.html) and caps the total message size (40 MB after encoding), so keep large files behind a link instead.

### One-Off Notifications

```typescript
await notificationService.createOneOffNotification({
  emailOrPhone: 'customer@example.com',
  firstName: 'Jane',
  lastName: 'Smith',
  notificationType: 'EMAIL',
  contextName: 'order-confirmation',
  contextParameters: { orderNumber: '12345' },
  title: 'Order Confirmation',
  bodyTemplate: '/templates/order-confirmation.pug',
  subjectTemplate: '/templates/subjects/order-confirmation.pug',
  sendAfter: new Date(),
});
```

## Logging

With a logger injected, the adapter logs the notification ID, attachment counts and the SES `MessageId` (useful to correlate with SES event notifications). On failure it logs only the error name and HTTP status, for example `MessageRejected (status 400)`: SES error messages can quote recipient addresses, so they are never logged. The original error is re-thrown unchanged.

## API Reference

### AwsSesNotificationAdapterFactory

- `create<TemplateRenderer>(templateRenderer, enqueueNotifications, config)`: create an adapter instance

### AwsSesNotificationAdapter

- `key`: `'aws-ses'`
- `notificationType`: `'EMAIL'`
- `supportsAttachments`: `true`
- `send(notification, context)`: render and send the email; resolves with the rendered template

### formatFromAddress(email, name?)

Builds the `From` value: ASCII names are quoted, non-ASCII names are RFC 2047 encoded.

## License

MIT
