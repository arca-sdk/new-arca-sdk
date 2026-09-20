
I'm Alejandro, the maintainer of this repository.

## Glossary

Arca: previously known as Afip, it is the tax authority in Argentina. It is responsible for issuing invoices and managing tax-related data.
Receipt ("Comprobante electrónico" in spanish): this can be:
1. Invoice ("factura" in spanish)
2. Delivery note ("remito" in spanish)
3. Credit note ("nota de crédito" in spanish), which is something that the seller issues to the buyer to cancel, reduce, or correct the value of a previously issued invoice. It serves to deduct money from an account, whether for merchandise returns, pricing errors, or subsequent discounts. Here is some examples:
- Product returns: When the customer returns some or all of the purchased merchandise.
- Billing errors: If a higher amount was charged by mistake or a price was incorrectly applied.
- Bonuses or discounts: To grant a price reduction after the invoice has been issued.
- Cancellation of transactions: When a sale or service is canceled entirely.
4. Debit note ("nota de débito" in spanish, which is a way to increase the amount of a previous invoice. This is either because of billing error, late payment interest or additional expenses like shipping).

Ticket: This is for when we record a sale but didn't emit an invoice. This has nothing to do with Arca, it's just for the app itself.

A lot of features you implement will be related to the receipt creation, printing, etc. Remember to always see if other apps will also need these features when implementing them in an app.


## Pull request title and description

Create a PR with a clear and descriptive title and description.

Example of a bad title: "Issue the invoice of a ticket recorded without one"
Example of a bad description: "Facturar on every ticket sin factura, in Últimos tickets (F4) and Comprobantes: asks for the class and receiver and emits the factura for the ticket exactly as it was charged. For the wrong shortcut, the customer who asks for the factura after paying, or ARCA having been down."

Example of a good title: "Allow the user to issue an invoice after recording a ticket"
Example of a good description: "The user should be able to issue an invoice after recording a ticket, in all places where we show the ticket details. This is useful also for when the sale was recorded without an invoice, either because of using the wrong shortcut or because Arca was down"


## Non breaking migrations

We deploy to production a lot of times a day. And a lot of our users don't refresh the page frecuently. So we must be careful when making changes to the convex database. Changes to the convex query/mutation's input validator should not cause an error for the old client. The same for the schema. I know that we cannot be backward compatible forever, but we should at least support a day or two.
