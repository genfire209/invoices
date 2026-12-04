# Invoices

A small web app for keeping vendor details and writing, tracking and printing invoices for them. Styled after the RED 13115 BRAVES site: black, one red, big tight type.

**Live:** https://genfire209.github.io/invoices/

## What it does

- **Vendors.** The landing page lists every vendor. **New vendor** opens a blank form with the vendor name, a contact person, two street address lines, city, state or region, postal code, a country text box, a phone number with its own country code box, and an email address. Each vendor gets the next ID in sequence: `v001`, `v002`, `v003`, and so on. IDs are never reused, even after a delete.
- **Vendor page.** Click a vendor to see their full details. From there you can update the vendor (the same form, filled in), delete the vendor (this also deletes their invoices), or create an invoice. The vendor's invoices are listed at the bottom.
- **Invoices.** Enter the currency at the top (a 3-letter code such as USD, EUR or INR), then add line items one at a time. Each line gets a serial number and has a description, quantity, unit price, tax (%), price before tax and price after tax. A saved line moves into the table, with **Add line item** below it. **Save invoice** takes you back to the vendor page. Invoice numbers run `INV-001`, `INV-002`, and so on.
- **On the vendor page,** each invoice row has a status menu (Draft, Sent, Paid, Cancelled) and a print button. Open an invoice to change it, print it, or delete it.
- **Printing.** Print opens your computer's own print dialog with a clean invoice layout. Choose a printer, or **Save as PDF** to keep a file. The PDF's suggested name is the invoice number and vendor name.

## Where the data lives

Everything is saved in your browser's local storage on the device you use. Nothing is sent to a server. This means:

- Data does not sync between devices or browsers.
- Clearing this site's data in the browser deletes your vendors and invoices.
- Browsers allow about 5 MB per site. A vendor takes about 0.5 KB and a 10-line invoice about 1.5 KB, so a few thousand invoices fit.
- All sites under `genfire209.github.io` share one browser storage area. The app keeps its data under its own key, `invoices-app:data`.

## Run it locally

No build step. Serve the `site` folder:

```sh
python3 -m http.server 8000 --directory site
```

Then open http://localhost:8000.

## Deploy

Every push to `main` runs `.github/workflows/pages.yml`, which publishes the `site` folder to GitHub Pages.
