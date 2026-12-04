'use strict';

(() => {
  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------
  const STORE_KEY = 'invoices-app:data';
  const STATUSES = [
    ['draft', 'Draft'],
    ['sent', 'Sent'],
    ['paid', 'Paid'],
    ['cancelled', 'Cancelled'],
  ];
  const STATUS_LABEL = Object.fromEntries(STATUSES);
  const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'CAD', 'AUD', 'JPY', 'CNY', 'SGD', 'AED', 'CHF', 'NZD', 'HKD', 'SEK', 'ZAR', 'MXN', 'BRL'];
  const KNOWN_CURRENCIES = (() => {
    try {
      return new Set(Intl.supportedValuesOf('currency'));
    } catch {
      return null;
    }
  })();

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : value);
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false || child === '') continue;
      node.append(child instanceof Node ? child : String(child));
    }
    return node;
  }

  // Static icon markup only (never user data).
  const ICONS = {
    printer:
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 9V3h10v6M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  };
  function icon(name) {
    const t = document.createElement('template');
    t.innerHTML = ICONS[name];
    return t.content.firstElementChild;
  }

  const now = () => new Date().toISOString();
  const pad3 = (n) => String(n).padStart(3, '0');
  const vendorIdFor = (n) => `v${pad3(n)}`;
  const invoiceIdFor = (n) => `INV-${pad3(n)}`;
  const idNumber = (id) => Number(String(id).replace(/^\D+/, '')) || 0;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const tidy = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  function fmtDate(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : dateFormat.format(d);
  }

  const qtyFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
  const fmtNumber = (n) => qtyFormat.format(n);

  function isCurrency(code) {
    if (!/^[A-Z]{3}$/.test(code)) return false;
    return KNOWN_CURRENCIES ? KNOWN_CURRENCIES.has(code) : true;
  }

  function digitsFor(currency) {
    if (!currency) return 2;
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    } catch {
      return 2;
    }
  }

  function money(amount, currency) {
    if (currency) {
      try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
      } catch {
        /* fall through */
      }
    }
    return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  }

  function round(x, digits) {
    const f = 10 ** digits;
    return Math.round(Number((x * f).toPrecision(15))) / f;
  }

  function calcLine(line, currency) {
    const d = digitsFor(currency);
    const before = round(line.quantity * line.unitPrice, d);
    const tax = round((before * (line.taxRate || 0)) / 100, d);
    return { before, tax, after: round(before + tax, d) };
  }

  function calcTotals(lines, currency) {
    const d = digitsFor(currency);
    let before = 0;
    let tax = 0;
    for (const line of lines) {
      const c = calcLine(line, currency);
      before += c.before;
      tax += c.tax;
    }
    before = round(before, d);
    tax = round(tax, d);
    return { before, tax, after: round(before + tax, d) };
  }

  // "" -> null, junk -> NaN, "1,250.50" -> 1250.5
  function parseNumber(raw) {
    const s = String(raw ?? '').trim().replace(/[\s,]/g, '');
    if (s === '') return null;
    if (/^-/.test(s)) return -1;
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }

  function addressLines(a = {}) {
    const region = [a.state, a.postalCode].filter(Boolean).join(' ');
    const cityLine = [a.city, region].filter(Boolean).join(', ');
    return [a.line1, a.line2, cityLine, a.country].filter(Boolean);
  }

  const formatPhone = (p) => (p && p.number ? tidy(`${p.code || ''} ${p.number}`) : '');

  // ---------------------------------------------------------------------------
  // Storage (localStorage, always read fresh so other tabs' changes are kept)
  // ---------------------------------------------------------------------------
  const blankStore = () => ({ version: 1, nextVendorNumber: 1, nextInvoiceNumber: 1, vendors: [], invoices: [] });
  let unreadableRaw = null;

  function readStore() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORE_KEY);
    } catch {
      return blankStore();
    }
    if (!raw) return blankStore();
    try {
      const data = JSON.parse(raw);
      const store = blankStore();
      store.vendors = Array.isArray(data.vendors) ? data.vendors : [];
      store.invoices = Array.isArray(data.invoices) ? data.invoices : [];
      const maxVendor = store.vendors.reduce((m, v) => Math.max(m, idNumber(v.id)), 0);
      const maxInvoice = store.invoices.reduce((m, i) => Math.max(m, idNumber(i.id)), 0);
      store.nextVendorNumber = Math.max(Number(data.nextVendorNumber) || 1, maxVendor + 1);
      store.nextInvoiceNumber = Math.max(Number(data.nextInvoiceNumber) || 1, maxInvoice + 1);
      return store;
    } catch {
      unreadableRaw = raw;
      return blankStore();
    }
  }

  function writeStore(store) {
    if (unreadableRaw) {
      // Never silently destroy data we couldn't read: keep a copy first.
      localStorage.setItem(`${STORE_KEY}:unreadable-backup`, unreadableRaw);
      unreadableRaw = null;
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  }

  function mutate(fn) {
    const store = readStore();
    const result = fn(store);
    writeStore(store);
    return result;
  }

  const findVendor = (store, id) => store.vendors.find((v) => v.id === id);
  const findInvoice = (store, id) => store.invoices.find((i) => i.id === id);
  const invoicesOf = (store, vendorId) => store.invoices.filter((i) => i.vendorId === vendorId);

  const SAVE_FAILED =
    "Couldn't save. This browser is blocking storage for this site or it's full. Allow site data for this page, then try again.";

  // ---------------------------------------------------------------------------
  // Routing (hash based, so it works on GitHub Pages without server rules)
  // ---------------------------------------------------------------------------
  let route = { name: 'list' };
  let lastHash = location.hash;
  let pendingFlash = null; // { text, highlight }
  let allowLeave = false;

  function parseRoute(hash = location.hash) {
    const h = hash.replace(/^#/, '');
    if (h === '') return { name: 'list' };
    if (!h.startsWith('/')) return null; // e.g. #main from the skip link
    const p = h.split('/').filter(Boolean).map(decodeURIComponent);
    if (p.length === 0 || p[0] !== 'vendors') return { name: 'list' };
    if (p.length === 2 && p[1] === 'new') return { name: 'vendor-new' };
    const vendorId = p[1];
    if (p.length === 2) return { name: 'vendor', vendorId };
    if (p.length === 3 && p[2] === 'edit') return { name: 'vendor-edit', vendorId };
    if (p.length === 4 && p[2] === 'invoices' && p[3] === 'new') return { name: 'invoice-new', vendorId };
    if (p.length === 4 && p[2] === 'invoices') return { name: 'invoice', vendorId, invoiceId: p[3] };
    return { name: 'list' };
  }

  function navigate(hash, flash) {
    pendingFlash = flash || null;
    allowLeave = true;
    if (location.hash === hash) {
      handleRoute();
      allowLeave = false;
    } else {
      location.hash = hash;
    }
  }

  function handleRoute({ silent = false } = {}) {
    const r = parseRoute() || { name: 'list' };
    route = r;
    const store = readStore();
    const vendor = r.vendorId ? findVendor(store, r.vendorId) : null;

    if (r.vendorId && !vendor) {
      renderMissing(`Vendor ${r.vendorId} not found`, 'This browser has no vendor with that ID. It may have been deleted.');
    } else if (r.name === 'vendor-new') {
      renderVendorForm(store, null, silent);
    } else if (r.name === 'vendor-edit') {
      renderVendorForm(store, vendor, silent);
    } else if (r.name === 'vendor') {
      renderVendor(store, vendor, silent);
    } else if (r.name === 'invoice-new') {
      renderInvoiceForm(store, vendor, null, silent);
    } else if (r.name === 'invoice') {
      const invoice = findInvoice(store, r.invoiceId);
      if (!invoice || invoice.vendorId !== vendor.id) {
        renderMissing(`Invoice ${r.invoiceId} not found`, `${vendor.name} has no invoice with that number. It may have been deleted.`, `#/vendors/${vendor.id}`);
      } else {
        renderInvoiceForm(store, vendor, invoice, silent);
      }
    } else {
      renderList(store, silent);
    }

    pendingFlash = null;
    lastHash = location.hash;
  }

  const VIEWS = ['view-list', 'view-vendor-form', 'view-vendor', 'view-invoice', 'view-missing'];

  function show(viewId, title, headingId, silent) {
    for (const id of VIEWS) $(id).hidden = id !== viewId;
    document.title = title ? `${title} – Invoices` : 'Invoices';
    const view = $(viewId);
    const flash = view.querySelector('[data-flash]');
    if (flash) {
      flash.textContent = '';
      if (pendingFlash) {
        const text = pendingFlash.text;
        requestAnimationFrame(() => {
          flash.textContent = text;
        });
      }
    }
    if (!silent && !initialLoad) {
      window.scrollTo(0, 0);
      $(headingId).focus({ preventScroll: true });
    }
  }

  // Announce a message in the current view's status line.
  function say(viewId, text) {
    const flash = $(viewId).querySelector('[data-flash]');
    if (!flash) return;
    flash.textContent = '';
    requestAnimationFrame(() => {
      flash.textContent = text;
    });
  }

  function markNew(item) {
    if (!item) return;
    item.classList.add('is-new');
    item.scrollIntoView({ block: 'nearest' });
    setTimeout(() => item.classList.remove('is-new'), 2600);
  }

  // ---------------------------------------------------------------------------
  // Form error helpers
  // ---------------------------------------------------------------------------
  function showErrors(form, summary, errors, { focusSummary = false, targetFor = (id) => id } = {}) {
    form.querySelectorAll('[aria-invalid="true"]').forEach((i) => i.removeAttribute('aria-invalid'));
    form.querySelectorAll('.field-error').forEach((p) => {
      p.hidden = true;
      p.textContent = '';
    });
    for (const [id, message] of errors) {
      const input = $(id);
      const p = $(`${id}-error`);
      if (input && input.matches('input, textarea, select')) input.setAttribute('aria-invalid', 'true');
      if (p) {
        p.textContent = message;
        p.hidden = false;
      }
    }
    const list = summary.querySelector('ul');
    list.replaceChildren(
      ...errors.map(([id, message]) => el('li', {}, el('a', { href: `#${targetFor(id)}`, dataset: { target: targetFor(id) }, text: message }))),
    );
    summary.hidden = errors.length === 0;
    if (errors.length && focusSummary) summary.focus();
  }

  function hideErrors(form, summary) {
    showErrors(form, summary, []);
  }

  // Error summary links focus their field without touching the URL.
  for (const id of ['vendor-errors', 'invoice-errors']) {
    $(id).addEventListener('click', (e) => {
      const link = e.target.closest('a[data-target]');
      if (!link) return;
      e.preventDefault();
      const target = $(link.dataset.target);
      if (target) {
        target.scrollIntoView({ block: 'center' });
        target.focus({ preventScroll: true });
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Confirm dialog (for deletes)
  // ---------------------------------------------------------------------------
  const dialog = $('confirm-dialog');
  $('confirm-ok').addEventListener('click', () => dialog.close('confirm'));
  $('confirm-cancel').addEventListener('click', () => dialog.close('cancel'));

  function confirmDialog({ title, body, confirm, cancel }) {
    $('confirm-title').textContent = title;
    $('confirm-body').textContent = body;
    $('confirm-ok').textContent = confirm;
    $('confirm-cancel').textContent = cancel;
    dialog.returnValue = '';
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
      dialog.showModal();
      $('confirm-cancel').focus();
    });
  }

  // ---------------------------------------------------------------------------
  // Landing: vendor list
  // ---------------------------------------------------------------------------
  function renderList(store, silent) {
    const vendors = store.vendors.slice().sort((a, b) => idNumber(a.id) - idNumber(b.id));
    const list = $('vendor-list');
    list.replaceChildren(...vendors.map((v) => vendorRow(v, invoicesOf(store, v.id).length)));
    list.hidden = vendors.length === 0;
    $('vendor-empty').hidden = vendors.length > 0;
    $('vendor-count').textContent = vendors.length ? plural(vendors.length, 'vendor', 'vendors') : '';
    $('list-stats').textContent = `${plural(vendors.length, 'vendor', 'vendors')} • ${plural(store.invoices.length, 'invoice', 'invoices')}`;
    const highlight = pendingFlash?.highlight;
    show('view-list', null, 'list-title', silent);
    if (highlight) markNew(list.querySelector(`[data-id="${CSS.escape(highlight)}"]`));
  }

  function vendorRow(v, invoiceCount) {
    const contact = [v.email, formatPhone(v.phone)].filter(Boolean);
    return el(
      'li',
      { class: 'ledger-item', dataset: { id: v.id } },
      el(
        'a',
        { class: 'ledger-row', href: `#/vendors/${encodeURIComponent(v.id)}` },
        el('span', { class: 'stamp', translate: 'no', text: v.id }),
        el(
          'span',
          { class: 'row-main' },
          el('span', { class: 'row-name', text: v.name }),
          v.contactPerson && el('span', { class: 'row-person', text: v.contactPerson }),
          el('span', { class: 'row-address', text: addressLines(v.address).join(', ') }),
        ),
        el(
          'span',
          { class: 'row-contact' },
          contact.map((c) => el('span', { class: 'row-contact-line', text: c })),
          el('span', { class: 'row-invoices', text: invoiceCount ? plural(invoiceCount, 'invoice', 'invoices') : 'No invoices' }),
        ),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Vendor form (new + update)
  // ---------------------------------------------------------------------------
  const vendorForm = $('vendor-form');
  const vendorErrors = $('vendor-errors');
  let vendorFormState = null; // { vendorId, snapshot, submitted }

  const VENDOR_INPUTS = ['name', 'contactPerson', 'line1', 'line2', 'city', 'state', 'postalCode', 'country', 'phoneCode', 'phoneNumber', 'email'];
  const vendorSnapshot = () => VENDOR_INPUTS.map((id) => $(id).value).join('\u0000');

  function renderVendorForm(store, vendor, silent) {
    vendorForm.reset();
    hideErrors(vendorForm, vendorErrors);
    const isEdit = Boolean(vendor);
    $('vendor-form-title').textContent = isEdit ? 'Update vendor' : 'New vendor';
    $('vendor-form-id').textContent = isEdit ? vendor.id : vendorIdFor(store.nextVendorNumber);
    $('vendor-form-id-note').textContent = isEdit ? 'Vendor ID' : 'Vendor ID, assigned when you save';
    $('vendor-save').textContent = isEdit ? 'Save changes' : 'Save vendor';
    const backHref = isEdit ? `#/vendors/${encodeURIComponent(vendor.id)}` : '#/';
    $('vendor-form-back').href = backHref;
    $('vendor-form-back-label').textContent = isEdit ? vendor.name : 'Invoices';
    $('vendor-cancel').href = backHref;

    if (isEdit) {
      const a = vendor.address || {};
      const values = {
        name: vendor.name,
        contactPerson: vendor.contactPerson,
        line1: a.line1,
        line2: a.line2,
        city: a.city,
        state: a.state,
        postalCode: a.postalCode,
        country: a.country,
        phoneCode: vendor.phone?.code,
        phoneNumber: vendor.phone?.number,
        email: vendor.email,
      };
      for (const id of VENDOR_INPUTS) $(id).value = values[id] || '';
    }

    vendorFormState = { vendorId: vendor?.id ?? null, snapshot: vendorSnapshot(), submitted: false };
    show('view-vendor-form', isEdit ? `Update ${vendor.name}` : 'New vendor', 'vendor-form-title', silent);
  }

  function validateVendor() {
    const val = (id) => tidy($(id).value);
    const data = {
      name: val('name'),
      contactPerson: val('contactPerson'),
      address: {
        line1: val('line1'),
        line2: val('line2'),
        city: val('city'),
        state: val('state'),
        postalCode: val('postalCode'),
        country: val('country'),
      },
      phone: { code: '', number: '' },
      email: val('email'),
    };
    const errors = [];
    if (!data.name) errors.push(['name', 'Enter the vendor name']);
    if (!data.address.line1) errors.push(['line1', 'Enter the street address']);
    if (!data.address.city) errors.push(['city', 'Enter the city or town']);
    if (!data.address.country) errors.push(['country', 'Enter the country']);

    const code = val('phoneCode').replace(/[\s()]/g, '');
    const number = val('phoneNumber');
    const digits = number.replace(/[\s().-]/g, '');
    if (code || digits) {
      if (!code) errors.push(['phoneCode', 'Enter the country code, like +1 or +91']);
      else if (!/^\+?\d{1,3}(-\d{1,4})?$/.test(code)) errors.push(['phoneCode', 'Country code should be digits, like +1 or +44']);
      if (!digits) errors.push(['phoneNumber', 'Enter the phone number, or clear the country code']);
      else if (!/^\d{4,14}$/.test(digits)) errors.push(['phoneNumber', 'Phone number should be 4 to 14 digits']);
      data.phone = { code: code ? `+${code.replace(/^\+/, '')}` : '', number };
    }
    if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
      errors.push(['email', 'Enter an email address like name@example.com']);
    }
    return { errors, data };
  }

  vendorForm.addEventListener('input', () => {
    if (vendorFormState?.submitted) showErrors(vendorForm, vendorErrors, validateVendor().errors);
  });

  vendorForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!vendorFormState) return;
    vendorFormState.submitted = true;
    const { errors, data } = validateVendor();
    showErrors(vendorForm, vendorErrors, errors, { focusSummary: true });
    if (errors.length) return;

    const editingId = vendorFormState.vendorId;
    let saved;
    try {
      saved = mutate((store) => {
        if (editingId) {
          const v = findVendor(store, editingId);
          if (!v) throw new Error('missing');
          Object.assign(v, data, { updatedAt: now() });
          return v;
        }
        const n = store.nextVendorNumber;
        const v = { id: vendorIdFor(n), ...data, createdAt: now(), updatedAt: now() };
        store.vendors.push(v);
        store.nextVendorNumber = n + 1;
        return v;
      });
    } catch (err) {
      const message = err.message === 'missing' ? 'This vendor was deleted in another tab, so it can’t be updated.' : SAVE_FAILED;
      showErrors(vendorForm, vendorErrors, [['vendor-save', message]], { focusSummary: true });
      return;
    }
    vendorFormState = null;
    if (editingId) {
      navigate(`#/vendors/${encodeURIComponent(saved.id)}`, { text: `Saved changes to ${saved.name}.` });
    } else {
      navigate('#/', { text: `Added ${saved.name} as ${saved.id}.`, highlight: saved.id });
    }
  });

  // ---------------------------------------------------------------------------
  // Vendor details
  // ---------------------------------------------------------------------------
  let currentVendorId = null;

  function detailRow(label, ...value) {
    const content = value.flat().filter(Boolean);
    return el(
      'div',
      { class: 'detail' },
      el('dt', { text: label }),
      el('dd', {}, content.length ? content : el('span', { class: 'not-set', text: 'Not added' })),
    );
  }

  function renderVendor(store, v, silent) {
    currentVendorId = v.id;
    const base = `#/vendors/${encodeURIComponent(v.id)}`;
    $('vendor-id').textContent = v.id;
    $('vendor-title').textContent = v.name;
    $('vendor-new-invoice').href = `${base}/invoices/new`;
    $('vendor-edit').href = `${base}/edit`;

    const phone = formatPhone(v.phone);
    $('vendor-details').replaceChildren(
      detailRow('Contact person', v.contactPerson),
      detailRow('Address', addressLines(v.address).map((line) => el('span', { class: 'address-line', text: line }))),
      detailRow('Phone', phone && el('a', { href: `tel:${phone.replace(/[^\d+]/g, '')}`, text: phone })),
      detailRow('Email', v.email && el('a', { href: `mailto:${v.email}`, text: v.email })),
    );
    $('vendor-added').textContent = `Added ${fmtDate(v.createdAt)}`;

    const invoices = invoicesOf(store, v.id).sort((a, b) => idNumber(b.id) - idNumber(a.id));
    const list = $('invoice-list');
    list.replaceChildren(...invoices.map((inv) => invoiceRow(inv, v)));
    list.hidden = invoices.length === 0;
    $('invoice-empty').hidden = invoices.length > 0;
    $('invoice-count').textContent = invoices.length ? plural(invoices.length, 'invoice', 'invoices') : '';

    const highlight = pendingFlash?.highlight;
    show('view-vendor', v.name, 'vendor-title', silent);
    if (highlight) markNew(list.querySelector(`[data-id="${CSS.escape(highlight)}"]`));
  }

  function invoiceRow(inv, vendor) {
    const currency = isCurrency(inv.currency) ? inv.currency : '';
    const totals = calcTotals(inv.lines || [], currency);
    const select = el(
      'select',
      { class: 'status-select', 'aria-label': `Status of ${inv.id}` },
      STATUSES.map(([value, label]) => el('option', { value, text: label })),
    );
    select.value = STATUS_LABEL[inv.status] ? inv.status : 'draft';

    const item = el(
      'li',
      { class: 'invoice-item', dataset: { id: inv.id, status: select.value } },
      el(
        'a',
        { class: 'invoice-link', href: `#/vendors/${encodeURIComponent(vendor.id)}/invoices/${encodeURIComponent(inv.id)}` },
        el('span', { class: 'stamp', translate: 'no', text: inv.id }),
        el(
          'span',
          { class: 'invoice-meta' },
          el('span', { class: 'invoice-date', text: fmtDate(inv.createdAt) }),
          el('span', { class: 'invoice-lines', text: plural((inv.lines || []).length, 'line item', 'line items') }),
        ),
        el('span', { class: 'invoice-total', text: money(totals.after, currency) }),
      ),
      el('span', { class: 'status-wrap' }, select),
      el(
        'button',
        { class: 'icon-button', type: 'button', 'aria-label': `Print ${inv.id}`, title: 'Print or save as PDF', onclick: () => printSaved(inv.id) },
        icon('printer'),
      ),
    );

    select.addEventListener('change', () => {
      try {
        mutate((store) => {
          const target = findInvoice(store, inv.id);
          if (!target) throw new Error('missing');
          target.status = select.value;
          target.updatedAt = now();
        });
      } catch (err) {
        if (err.message === 'missing') {
          handleRoute({ silent: true });
          say('view-vendor', `${inv.id} was deleted in another tab.`);
        } else {
          select.value = item.dataset.status;
          say('view-vendor', SAVE_FAILED);
        }
        return;
      }
      item.dataset.status = select.value;
      say('view-vendor', `${inv.id} is now ${STATUS_LABEL[select.value]}.`);
    });

    return item;
  }

  $('vendor-delete').addEventListener('click', async () => {
    const store = readStore();
    const v = findVendor(store, currentVendorId);
    if (!v) return handleRoute();
    const count = invoicesOf(store, v.id).length;
    const ok = await confirmDialog({
      title: `Delete ${v.name}?`,
      body: count
        ? `This deletes vendor ${v.id} and ${plural(count, 'invoice', 'invoices')} from this browser. You can’t undo this.`
        : `This deletes vendor ${v.id} from this browser. You can’t undo this.`,
      confirm: 'Delete vendor',
      cancel: 'Cancel',
    });
    if (!ok) return;
    try {
      mutate((s) => {
        s.vendors = s.vendors.filter((x) => x.id !== v.id);
        s.invoices = s.invoices.filter((i) => i.vendorId !== v.id);
      });
    } catch {
      say('view-vendor', SAVE_FAILED);
      return;
    }
    navigate('#/', { text: `Deleted ${v.name} (${v.id}).` });
  });

  // ---------------------------------------------------------------------------
  // Invoice form (new + update)
  // ---------------------------------------------------------------------------
  const invoiceForm = $('invoice-form');
  const invoiceErrors = $('invoice-errors');
  const lineEditor = $('line-editor');
  const LINE_INPUTS = ['lineDescription', 'lineQuantity', 'lineUnitPrice', 'lineTax'];
  let inv = null; // { vendorId, invoiceId, previewId, createdAt, status, lines, editing, snapshot, editorSnapshot, submitted, lineTried }

  $('currency-options').replaceChildren(...COMMON_CURRENCIES.map((c) => el('option', { value: c })));

  const currencyValue = () => $('currency').value.trim().toUpperCase();
  const currentCurrency = () => (isCurrency(currencyValue()) ? currencyValue() : '');
  const invoiceSnapshot = () => JSON.stringify({ c: currencyValue(), l: inv.lines });
  const editorSnapshot = () => LINE_INPUTS.map((id) => $(id).value).join('\u0000');
  const editorOpen = () => inv && inv.editing !== null;
  const editorChanged = () => editorOpen() && editorSnapshot() !== inv.editorSnapshot;

  function renderInvoiceForm(store, vendor, invoice, silent) {
    const isEdit = Boolean(invoice);
    inv = {
      vendorId: vendor.id,
      invoiceId: invoice?.id ?? null,
      previewId: invoice?.id ?? invoiceIdFor(store.nextInvoiceNumber),
      createdAt: invoice?.createdAt ?? null,
      status: invoice?.status ?? 'draft',
      lines: (invoice?.lines || []).map((l) => ({ ...l })),
      editing: null,
      snapshot: '',
      editorSnapshot: '',
      submitted: false,
      lineTried: false,
    };

    invoiceForm.reset();
    hideErrors(invoiceForm, invoiceErrors);
    $('currency').value = invoice?.currency ?? '';

    const vendorHref = `#/vendors/${encodeURIComponent(vendor.id)}`;
    $('invoice-back').href = vendorHref;
    $('invoice-back-label').textContent = vendor.name;
    $('invoice-cancel').href = vendorHref;
    $('invoice-title').textContent = isEdit ? 'Invoice' : 'New invoice';
    $('invoice-for').replaceChildren('For ', el('strong', { text: vendor.name }), ' ', el('span', { class: 'stamp stamp-inline', translate: 'no', text: vendor.id }));
    $('invoice-id').textContent = inv.previewId;
    $('invoice-id-note').textContent = isEdit
      ? `Created ${fmtDate(invoice.createdAt)}, ${STATUS_LABEL[inv.status] || 'Draft'}`
      : 'Invoice number, assigned when you save';
    $('invoice-tools').hidden = !isEdit;

    if (isEdit && inv.lines.length) closeEditor();
    else openEditor('new', { focus: false });

    inv.snapshot = invoiceSnapshot();
    show('view-invoice', isEdit ? `${invoice.id} for ${vendor.name}` : `New invoice for ${vendor.name}`, 'invoice-title', silent);
  }

  function renderLines() {
    const currency = currentCurrency();
    const locked = editorOpen();
    const rows = inv.lines.map((line, i) => {
      const c = calcLine(line, currency);
      const n = i + 1;
      return el(
        'tr',
        { class: inv.editing === i ? 'is-editing' : null },
        el('td', { class: 'num serial', 'data-label': 'No.', text: String(n) }),
        el('td', { class: 'desc', 'data-label': 'Description', text: line.description }),
        el('td', { class: 'num', 'data-label': 'Quantity', text: fmtNumber(line.quantity) }),
        el('td', { class: 'num', 'data-label': 'Unit price', text: money(line.unitPrice, currency) }),
        el('td', { class: 'num', 'data-label': 'Price before tax', text: money(c.before, currency) }),
        el(
          'td',
          { class: 'num', 'data-label': 'Tax' },
          el(
            'span',
            { class: 'tax-cell' },
            el('span', { class: 'tax-rate', text: `${fmtNumber(line.taxRate || 0)}%` }),
            el('span', { class: 'tax-amount', text: money(c.tax, currency) }),
          ),
        ),
        el('td', { class: 'num after', 'data-label': 'Price after tax', text: money(c.after, currency) }),
        el(
          'td',
          { class: 'row-actions' },
          el('button', { class: 'text-button', type: 'button', disabled: locked, 'aria-label': `Edit line ${n}`, text: 'Edit', onclick: () => openEditor(i) }),
          el('button', { class: 'text-button text-danger', type: 'button', disabled: locked, 'aria-label': `Remove line ${n}`, text: 'Remove', onclick: () => removeLine(i) }),
        ),
      );
    });
    $('lines-body').replaceChildren(...rows);

    const t = calcTotals(inv.lines, currency);
    const totalRow = (label, value, cls) =>
      el('tr', { class: cls }, el('th', { scope: 'row', colspan: '6', text: label }), el('td', { class: 'num', 'data-label': label, text: money(value, currency) }), el('td'));
    $('lines-foot').replaceChildren(
      totalRow('Total before tax', t.before, 'sum'),
      totalRow('Tax', t.tax, 'sum'),
      totalRow('Total after tax', t.after, 'grand'),
    );

    $('lines-wrap').hidden = inv.lines.length === 0;
    $('line-add').hidden = editorOpen();
  }

  function setLineErrors(errors) {
    for (const id of LINE_INPUTS) {
      $(id).removeAttribute('aria-invalid');
      const p = $(`${id}-error`);
      p.hidden = true;
      p.textContent = '';
    }
    for (const [id, message] of errors) {
      $(id).setAttribute('aria-invalid', 'true');
      const p = $(`${id}-error`);
      p.textContent = message;
      p.hidden = false;
    }
  }

  function openEditor(which, { focus = true } = {}) {
    inv.editing = which;
    inv.lineTried = false;
    const line = which === 'new' ? null : inv.lines[which];
    $('line-serial').textContent = String(which === 'new' ? inv.lines.length + 1 : which + 1);
    $('line-editor-label').textContent = which === 'new' ? 'New line item' : 'Edit line item';
    $('lineDescription').value = line ? line.description : '';
    $('lineQuantity').value = line ? String(line.quantity) : '1';
    $('lineUnitPrice').value = line ? String(line.unitPrice) : '';
    $('lineTax').value = line && line.taxRate ? String(line.taxRate) : '';
    setLineErrors([]);
    $('line-save').textContent = which === 'new' ? 'Save line item' : 'Save changes to line';
    $('line-cancel').hidden = which === 'new' && inv.lines.length === 0;
    lineEditor.hidden = false;
    updateEditorOutputs();
    inv.editorSnapshot = editorSnapshot();
    renderLines();
    if (focus) $('lineDescription').focus();
  }

  function closeEditor() {
    inv.editing = null;
    lineEditor.hidden = true;
    setLineErrors([]);
    renderLines();
  }

  function readLine() {
    const description = tidy($('lineDescription').value);
    const quantity = parseNumber($('lineQuantity').value);
    const unitPrice = parseNumber($('lineUnitPrice').value);
    const taxRaw = $('lineTax').value.trim().replace(/%$/, '');
    const taxRate = taxRaw === '' ? 0 : parseNumber(taxRaw);
    const errors = [];
    if (!description) errors.push(['lineDescription', 'Enter a description']);

    if (quantity === null) errors.push(['lineQuantity', 'Enter a quantity, like 1 or 2.5']);
    else if (quantity < 0 || quantity === 0) errors.push(['lineQuantity', 'Quantity must be more than 0']);
    else if (Number.isNaN(quantity)) errors.push(['lineQuantity', 'Quantity should be a number, like 1 or 2.5']);
    else if (quantity > 1e9) errors.push(['lineQuantity', 'Quantity is too large']);

    if (unitPrice === null) errors.push(['lineUnitPrice', 'Enter the unit price, like 120 or 99.50']);
    else if (unitPrice < 0) errors.push(['lineUnitPrice', 'Unit price can’t be negative']);
    else if (Number.isNaN(unitPrice)) errors.push(['lineUnitPrice', 'Unit price should be a number, like 120 or 99.50']);
    else if (unitPrice > 1e12) errors.push(['lineUnitPrice', 'Unit price is too large']);

    if (Number.isNaN(taxRate) || taxRate < 0) errors.push(['lineTax', 'Tax should be a percentage, like 18 or 7.5']);
    else if (taxRate > 100) errors.push(['lineTax', 'Tax should be 100% or less']);

    return { errors, line: { description, quantity, unitPrice, taxRate } };
  }

  function updateEditorOutputs() {
    const currency = currentCurrency();
    const { errors, line } = readLine();
    const numbersOk = !errors.some(([id]) => id !== 'lineDescription');
    if (!numbersOk) {
      $('lineBefore').textContent = '—';
      $('lineAfter').textContent = '—';
      $('lineTaxNote').textContent = '';
      return;
    }
    const c = calcLine(line, currency);
    $('lineBefore').textContent = money(c.before, currency);
    $('lineAfter').textContent = money(c.after, currency);
    $('lineTaxNote').textContent = c.tax ? `includes ${money(c.tax, currency)} tax` : 'no tax';
  }

  // Returns true if the line was saved.
  function saveLine({ focusNext = true } = {}) {
    inv.lineTried = true;
    const { errors, line } = readLine();
    setLineErrors(errors);
    if (errors.length) {
      $(errors[0][0]).focus();
      return false;
    }
    let n;
    if (inv.editing === 'new') {
      inv.lines.push(line);
      n = inv.lines.length;
    } else {
      inv.lines[inv.editing] = line;
      n = inv.editing + 1;
    }
    closeEditor();
    say('view-invoice', `Saved line ${n}.`);
    if (inv.submitted) validateInvoice();
    if (focusNext) $('line-add').focus();
    return true;
  }

  function removeLine(i) {
    inv.lines.splice(i, 1);
    say('view-invoice', `Removed line ${i + 1}.`);
    if (inv.lines.length === 0) {
      openEditor('new');
    } else {
      renderLines();
      $('line-add').focus();
    }
    if (inv.submitted) validateInvoice();
  }

  $('line-save').addEventListener('click', () => saveLine());
  $('line-cancel').addEventListener('click', () => {
    closeEditor();
    $('line-add').focus();
  });
  $('line-add').addEventListener('click', () => openEditor('new'));

  lineEditor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      saveLine();
    } else if (e.key === 'Escape' && !$('line-cancel').hidden) {
      e.preventDefault();
      closeEditor();
      $('line-add').focus();
    }
  });

  lineEditor.addEventListener('input', () => {
    updateEditorOutputs();
    if (inv.lineTried) setLineErrors(readLine().errors);
  });

  $('currency').addEventListener('input', () => {
    renderLines();
    if (editorOpen()) updateEditorOutputs();
    if (inv.submitted) validateInvoice();
  });
  $('currency').addEventListener('blur', () => {
    $('currency').value = currencyValue();
  });

  function validateInvoice({ focusSummary = false } = {}) {
    const errors = [];
    const code = currencyValue();
    if (!code) errors.push(['currency', 'Enter the currency, like USD or INR']);
    else if (!isCurrency(code)) errors.push(['currency', `${code} isn’t a currency code. Use 3 letters, like USD or INR`]);

    if (editorChanged()) {
      errors.push(['lines', `Save or cancel line ${$('line-serial').textContent} before saving the invoice`]);
    } else if (inv.lines.length === 0) {
      errors.push(['lines', 'Add at least one line item']);
    }
    showErrors(invoiceForm, invoiceErrors, errors, {
      focusSummary,
      targetFor: (id) => (id === 'lines' ? (editorOpen() ? 'lineDescription' : 'line-add') : id),
    });
    return errors;
  }

  invoiceForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!inv) return;
    inv.submitted = true;

    // A finished line still in the editor is saved along with the invoice.
    if (editorChanged() && readLine().errors.length === 0) saveLine({ focusNext: false });
    else if (editorOpen() && !editorChanged() && inv.lines.length > 0) closeEditor();

    const errors = validateInvoice({ focusSummary: true });
    if (errors.length) return;

    const currency = currencyValue();
    const { vendorId, invoiceId } = inv;
    let saved;
    try {
      saved = mutate((store) => {
        if (!findVendor(store, vendorId)) throw new Error('vendor-missing');
        if (invoiceId) {
          const target = findInvoice(store, invoiceId);
          if (!target) throw new Error('missing');
          target.currency = currency;
          target.lines = inv.lines;
          target.updatedAt = now();
          return target;
        }
        const n = store.nextInvoiceNumber;
        const created = { id: invoiceIdFor(n), vendorId, currency, status: 'draft', lines: inv.lines, createdAt: now(), updatedAt: now() };
        store.invoices.push(created);
        store.nextInvoiceNumber = n + 1;
        return created;
      });
    } catch (err) {
      const message =
        err.message === 'vendor-missing'
          ? 'This vendor was deleted in another tab, so the invoice can’t be saved.'
          : err.message === 'missing'
            ? 'This invoice was deleted in another tab, so it can’t be updated.'
            : SAVE_FAILED;
      showErrors(invoiceForm, invoiceErrors, [['invoice-save', message]], { focusSummary: true });
      return;
    }
    inv = null;
    navigate(`#/vendors/${encodeURIComponent(vendorId)}`, {
      text: invoiceId ? `Saved changes to ${saved.id}.` : `Saved invoice ${saved.id}.`,
      highlight: saved.id,
    });
  });

  $('invoice-delete').addEventListener('click', async () => {
    if (!inv?.invoiceId) return;
    const { invoiceId, vendorId } = inv;
    const ok = await confirmDialog({
      title: `Delete ${invoiceId}?`,
      body: `This deletes invoice ${invoiceId} and its line items from this browser. You can’t undo this.`,
      confirm: 'Delete invoice',
      cancel: 'Cancel',
    });
    if (!ok) return;
    try {
      mutate((s) => {
        s.invoices = s.invoices.filter((i) => i.id !== invoiceId);
      });
    } catch {
      say('view-invoice', SAVE_FAILED);
      return;
    }
    inv = null;
    navigate(`#/vendors/${encodeURIComponent(vendorId)}`, { text: `Deleted invoice ${invoiceId}.` });
  });

  $('invoice-print').addEventListener('click', () => {
    const vendor = findVendor(readStore(), inv?.vendorId);
    if (!vendor) return;
    printInvoice(draftForPrint(), vendor);
  });

  // What is on screen right now, including unsaved edits.
  function draftForPrint() {
    return {
      id: inv.previewId,
      currency: currentCurrency(),
      status: inv.status,
      createdAt: inv.createdAt || now(),
      lines: inv.lines,
      unsaved: !inv.invoiceId,
    };
  }

  // ---------------------------------------------------------------------------
  // Printing: fill #print-root, let the system print dialog take over
  // ---------------------------------------------------------------------------
  const printRoot = $('print-root');
  let printPrepared = false;
  let titleBeforePrint = '';

  function printSaved(invoiceId) {
    const store = readStore();
    const saved = findInvoice(store, invoiceId);
    const vendor = saved && findVendor(store, saved.vendorId);
    if (!saved || !vendor) return handleRoute({ silent: true });
    printInvoice(saved, vendor);
  }

  function printInvoice(invoice, vendor) {
    preparePrint(invoice, vendor);
    window.print();
  }

  function preparePrint(invoice, vendor) {
    printRoot.replaceChildren(buildPrintDocument(invoice, vendor));
    document.body.classList.add('is-printing');
    if (!printPrepared) titleBeforePrint = document.title;
    // Becomes the suggested file name when saving as PDF.
    document.title = `${invoice.id} ${vendor.name}`;
    printPrepared = true;
  }

  window.addEventListener('beforeprint', () => {
    // Ctrl/Cmd+P on an invoice page prints the invoice, not the form.
    if (!printPrepared && inv && (route.name === 'invoice' || route.name === 'invoice-new')) {
      const vendor = findVendor(readStore(), inv.vendorId);
      if (vendor) preparePrint(draftForPrint(), vendor);
    }
  });

  window.addEventListener('afterprint', () => {
    if (!printPrepared) return;
    document.body.classList.remove('is-printing');
    printRoot.replaceChildren();
    document.title = titleBeforePrint;
    printPrepared = false;
  });

  function buildPrintDocument(invoice, vendor) {
    const currency = isCurrency(invoice.currency) ? invoice.currency : '';
    const lines = invoice.lines || [];
    const t = calcTotals(lines, currency);
    const phone = formatPhone(vendor.phone);
    const status = STATUS_LABEL[invoice.status] || 'Draft';

    const meta = (label, value) => el('div', { class: 'pdoc-meta-row' }, el('dt', { text: label }), el('dd', { text: value }));

    const head = el(
      'tr',
      {},
      ['No.', 'Description', 'Quantity', 'Unit price', 'Price before tax', 'Tax', 'Price after tax'].map((h, i) =>
        el('th', { scope: 'col', class: i === 1 ? null : 'num', text: h }),
      ),
    );
    const body = lines.map((line, i) => {
      const c = calcLine(line, currency);
      return el(
        'tr',
        {},
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', { class: 'desc', text: line.description }),
        el('td', { class: 'num', text: fmtNumber(line.quantity) }),
        el('td', { class: 'num', text: money(line.unitPrice, currency) }),
        el('td', { class: 'num', text: money(c.before, currency) }),
        el('td', { class: 'num', text: `${fmtNumber(line.taxRate || 0)}% (${money(c.tax, currency)})` }),
        el('td', { class: 'num', text: money(c.after, currency) }),
      );
    });
    const sum = (label, value, cls) =>
      el('tr', { class: cls }, el('th', { scope: 'row', colspan: '6', text: label }), el('td', { class: 'num', text: money(value, currency) }));

    return el(
      'article',
      { class: 'pdoc' },
      el(
        'header',
        { class: 'pdoc-head' },
        el('div', {}, el('h1', { class: 'pdoc-title', text: 'Invoice' }), el('p', { class: 'pdoc-number' }, el('span', { class: 'stamp', text: invoice.id }))),
        el(
          'dl',
          { class: 'pdoc-meta' },
          meta('Invoice date', fmtDate(invoice.createdAt)),
          meta('Currency', currency || 'Not set'),
          meta('Status', invoice.unsaved ? 'Not saved yet' : status),
        ),
      ),
      el(
        'section',
        { class: 'pdoc-party' },
        el('h2', { text: 'Vendor' }),
        el('p', { class: 'pdoc-party-name' }, vendor.name, ' ', el('span', { class: 'pdoc-vendor-id', text: `(${vendor.id})` })),
        vendor.contactPerson && el('p', { text: `Attn: ${vendor.contactPerson}` }),
        addressLines(vendor.address).map((line) => el('p', { text: line })),
        phone && el('p', { text: phone }),
        vendor.email && el('p', { text: vendor.email }),
      ),
      el(
        'table',
        { class: 'pdoc-lines' },
        el('thead', {}, head),
        el('tbody', {}, body),
        el('tfoot', {}, sum('Total before tax', t.before, 'sum'), sum('Tax', t.tax, 'sum'), sum('Total after tax', t.after, 'grand')),
      ),
      invoice.status === 'paid' && !invoice.unsaved && el('p', { class: 'stamp pdoc-status-stamp', text: 'PAID' }),
      invoice.status === 'cancelled' && !invoice.unsaved && el('p', { class: 'stamp pdoc-status-stamp is-void', text: 'CANCELLED' }),
    );
  }

  // ---------------------------------------------------------------------------
  // Not found
  // ---------------------------------------------------------------------------
  function renderMissing(title, body, backHref = '#/') {
    $('missing-title').textContent = title;
    $('missing-body').textContent = body;
    const link = $('view-missing').querySelector('a');
    link.href = backHref;
    link.textContent = backHref === '#/' ? 'Back to invoices' : 'Back to vendor';
    show('view-missing', title, 'missing-title', false);
  }

  // ---------------------------------------------------------------------------
  // Unsaved changes guard
  // ---------------------------------------------------------------------------
  function isDirty() {
    if ((route.name === 'vendor-new' || route.name === 'vendor-edit') && vendorFormState) {
      return vendorSnapshot() !== vendorFormState.snapshot;
    }
    if ((route.name === 'invoice-new' || route.name === 'invoice') && inv) {
      return invoiceSnapshot() !== inv.snapshot || editorChanged();
    }
    return false;
  }

  window.addEventListener('hashchange', () => {
    if (parseRoute() === null) return;
    if (!allowLeave && isDirty() && !window.confirm('Leave without saving? Your changes will be lost.')) {
      history.replaceState(null, '', lastHash || '#/');
      return;
    }
    allowLeave = false;
    handleRoute();
  });

  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Another tab changed the data: refresh read-only screens, update ID previews.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY) return;
    if (route.name === 'list' || route.name === 'vendor') {
      handleRoute({ silent: true });
    } else if (route.name === 'vendor-new') {
      $('vendor-form-id').textContent = vendorIdFor(readStore().nextVendorNumber);
    } else if (route.name === 'invoice-new' && inv) {
      inv.previewId = invoiceIdFor(readStore().nextInvoiceNumber);
      $('invoice-id').textContent = inv.previewId;
    }
  });

  $('skip-link').addEventListener('click', (e) => {
    e.preventDefault();
    $('main').focus();
  });

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  let initialLoad = true;
  handleRoute();
  initialLoad = false;
  // The title's entrance plays once per visit, not on every return to the list.
  setTimeout(() => document.documentElement.classList.add('entered'), 1400);
})();
