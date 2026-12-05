import {createTransport} from 'nodemailer';

export type MailOptions = {
	readonly host: string;
	readonly port: number;
	readonly secure: boolean;
	readonly user: string | undefined;
	readonly pass: string | undefined;
	readonly from: string;
	readonly to: readonly string[];
	readonly subject: string;
};

export type MailContent = {readonly html: string; readonly text: string};

/** Sends the digest over SMTP. The HTML body is the report itself; nothing is uploaded. */
export async function sendMail(options: MailOptions, content: MailContent): Promise<void> {
	const transport = createTransport({
		host: options.host,
		port: options.port,
		secure: options.secure,
		...(options.user !== undefined && options.pass !== undefined ? {auth: {user: options.user, pass: options.pass}} : {}),
	});
	try {
		await transport.sendMail({
			from: options.from,
			to: [...options.to],
			subject: options.subject,
			text: content.text,
			html: content.html,
		});
	} finally {
		transport.close();
	}
}
