export interface TicketInput {
    senderEmail: string;
    subject: string;
    body: string;
    source: "email" | "web_form" | "api";
}
