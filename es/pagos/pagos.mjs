import { closestPayment, makeSchedule } from './calculo.mjs';

const byId = id => document.getElementById('pagos-' + id);
const form = byId('form');
const fields = form.elements;
const years = document.getElementById('pagos').dataset.years.trim().split(/\s+/).filter(year => /^\d{4}$/.test(year));
const currency = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const dateFormat = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('es-MX', { month: 'long', timeZone: 'UTC' });
const cdmx = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' });
const storageKey = 'pagos-facultad-ciencias-v1';
const query = new URL(location.href).searchParams;
const hasSharedCase = ['cat', 'h', 'y', 'q', 'ant', 'agu'].some(key => query.has(key));
const evidenceLabels = {
  talon: 'Verificado en talón', fuente: 'Según la fuente oficial', estimado: 'Importe estimado',
  pendiente: 'Pendiente de verificar'
};
const knownSources = {
  calendar: 'Calendario nominal de pagos · DGP', cct: 'Contrato Colectivo de Trabajo UNAM–AAPAUNAM',
  dgapa: 'Políticas de Operación Presupuestal · DGAPA', dgp: 'Tabulador académico y prestaciones · DGP',
  issste: 'Ley del ISSSTE'
};

let saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch { saved = {}; }
const today = () => {
  const parts = Object.fromEntries(cdmx.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
};
const money = amount => currency.format((amount || 0) / 100);
const showDate = date => dateFormat.format(new Date(date + 'T00:00:00Z'));
const option = (value, label) => new Option(label, value);
const qnaLabel = item => 'QNA ' + String(item.qna).padStart(2, '0') + (item.double ? '–' + (item.qna + 1) : '');

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function validNumber(value, step, max) {
  const n = Number(value);
  return value !== null && String(value ?? '').trim() !== '' && Number.isFinite(n) && n >= 0 && n <= max && Number.isInteger(n / step);
}

function showNotice(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

function restore() {
  const model = hasSharedCase ? {
    category: query.get('cat'), hours: query.get('h'), years: query.get('ant'), bonus: query.get('agu')
  } : saved;
  if (validNumber(model.hours, 0.5, 15)) fields.hours.value = model.hours;
  if (validNumber(model.years, 1, 70)) fields.years.value = model.years;
  if (['1', '2'].includes(String(model.bonus))) fields.bonus.value = model.bonus;
  fields.remember.checked = !hasSharedCase && saved.remember === true;
  return model.category;
}

function persist() {
  if (!fields.remember.checked) return;
  const settings = Object.fromEntries(new FormData(form));
  settings.remember = true;
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* Storage can be disabled. */ }
}

function inputs() {
  const hours = Number(fields.hours.value);
  const bonus = Number(fields.bonus.value);
  return {
    category: fields.category.value, years: Number(fields.years.value),
    firstHours: hours, secondHours: hours, priorHours: hours,
    bonus, priorBonus: bonus, holidays: false
  };
}

const holidayAmounts = new Map();
let data;
let schedule = [];
let payment;
let renderId = 0;
let selectionIsManual = false;
const qSelect = byId('quincena');
const stubSelect = byId('stub-qna');
const previousQna = byId('prev');
const nextQna = byId('next-qna');

const calendarCaption = byId('calendar-caption').textContent;
const estimatedDate = qna => data.datesConfirmedThroughQna != null && qna > data.datesConfirmedThroughQna;
const dateFor = item => showDate(item.date) + (estimatedDate(item.qna) ? ' (fecha estimada)' : '');

function showYearNotice(model) {
  const notice = byId('provisional');
  const caption = byId('calendar-caption');
  notice.replaceChildren();
  notice.hidden = true;
  caption.textContent = calendarCaption;
  if (!model) return;
  const start = model.provisionalFromQna;
  const through = model.datesConfirmedThroughQna;
  const twoDigits = n => String(n).padStart(2, '0');
  const dates = through == null ? '' : ' Fechas estimadas desde la QNA ' + twoDigits(through + 1) + '.';
  if (start == null) {
    caption.textContent += dates;
    return;
  }
  const year = model.year;
  const range = 'QNA 01–' + twoDigits(start - 1);
  const from = 'QNA ' + twoDigits(start);
  const title = year + ' preliminar';
  const month = monthFormat.format(new Date(year + '-' + model.payments[start - 1] + 'T00:00:00Z'));
  const message = 'Para las ' + range + ' uso las tarifas de cierre de ' + (year - 1) +
    '. Desde ' + month + ' (' + from + ') mantengo esas tarifas como estimación base hasta la revisión salarial y contractual UNAM–AAPAUNAM ' +
    year + '–' + (year + 2) + '. Actualizaré la tabla cuando se publiquen los acuerdos y las fechas oficiales.';
  notice.append(element('strong', title), document.createTextNode(message + dates));
  notice.hidden = false;
  caption.textContent = title + ' · ' + range + ' con tarifas de cierre de ' + (year - 1) +
    '. Desde la ' + from + ' se proyectan las mismas tarifas en espera de la revisión salarial y contractual.' + dates;
}

async function loadYear(category) {
  const request = ++renderId;
  data = undefined;
  showYearNotice(null);
  byId('sources').replaceChildren();
  clearDynamic();
  form.setAttribute('aria-busy', 'true');
  showNotice('Cargando las tarifas y fechas de pago…');
  try {
    const requestedYear = fields.year.value;
    const response = await fetch(new URL('datos/' + requestedYear + '.json', import.meta.url));
    if (!response.ok) throw new Error('Datos no disponibles');
    const loaded = await response.json();
    if (request !== renderId) return;
    data = loaded;
    showYearNotice(data);
    fields.category.replaceChildren(...Object.entries(data.categories).map(([key, value]) => option(key, value.name)));
    fields.category.value = Object.prototype.hasOwnProperty.call(data.categories, category) ? category : 'ayudB';
    const sources = Object.entries(data.sources).filter(([key]) => Object.prototype.hasOwnProperty.call(knownSources, key));
    byId('sources').replaceChildren(...sources.map(([key, url]) => {
      const li = element('li');
      const label = key === 'calendar' && data.datesConfirmedThroughQna != null
        ? 'Calendario nominal de la DGP de ' + (data.year - 1) + ' · incluye las QNA 01–' + String(data.datesConfirmedThroughQna).padStart(2, '0') + ' de ' + data.year
        : knownSources[key] + (data.provisionalFromQna != null ? ' · referencia provisional' : '');
      const link = element('a', label);
      link.href = url;
      li.append(link);
      return li;
    }));
    selectionIsManual = false;
    update({ sharedQna: request === 1 ? query.get('q') : null });
    if (request === 1 && location.hash) reveal(location.hash.slice(1));
  } catch {
    if (request === renderId) {
      clearDynamic();
      showNotice('No pude cargar el modelo de este año. Puedes recargar la página o consultar la guía.');
    }
  } finally {
    if (request === renderId) form.removeAttribute('aria-busy');
  }
}

function clearDynamic() {
  closePopup();
  for (const id of ['projection', 'share-status', 'payment-date', 'next', 'payment-note', 'lines', 'calendar', 'bonus-next', 'stub-caption']) byId(id).replaceChildren();
  for (const id of ['amount', 'gross', 'deductions']) byId(id).textContent = '—';
  qSelect.replaceChildren();
  stubSelect.replaceChildren();
  stubSelect.disabled = previousQna.disabled = nextQna.disabled = true;
  byId('share').disabled = true;
}

function update({ sharedQna } = {}) {
  if (!data) return;
  if (!form.checkValidity()) {
    clearDynamic();
    showNotice('Revisa los campos de horas y antigüedad. Usa medias horas y años cumplidos.');
    return;
  }
  showNotice('');
  byId('share').disabled = false;
  const state = inputs();
  const result = makeSchedule(data, state);
  // Reuse the engine's rounding for the informational notes only.
  holidayAmounts.clear();
  for (const item of makeSchedule(data, { ...state, holidays: true }).schedule) {
    const extra = item.lines.find(line => line.id === 'descanso' && line.kind === 'income');
    if (extra) holidayAmounts.set(item.qna, extra);
  }
  byId('projection').textContent = 'Proyección de las 24 quincenas con la misma carga y antigüedad. La fecha de ingreso solo ajusta el aguinaldo. Julio y diciembre se pagan en exhibiciones dobles.';
  const previous = payment?.qna;
  schedule = result.schedule;
  const requested = sharedQna ?? (selectionIsManual ? previous : undefined);
  payment = schedule.find(item => item.qna === Number(requested) || (item.double && item.qna + 1 === Number(requested))) || closestPayment(schedule, today());
  if (sharedQna !== undefined && sharedQna !== null && schedule.some(item => item.qna === payment.qna && (
    item.qna === Number(sharedQna) || (item.double && item.qna + 1 === Number(sharedQna))))) selectionIsManual = true;
  qSelect.replaceChildren(...schedule.map(item => option(item.qna, qnaLabel(item) + ' · ' + dateFor(item))));
  stubSelect.replaceChildren(...schedule.map(item => option(item.qna, qnaLabel(item))));

  const bonusText = result.secondBonus > 0 && data.nextBonusDate
    ? 'Segunda exhibición del aguinaldo de ' + data.year + ' · ' + showDate(data.nextBonusDate) + (data.datesConfirmedThroughQna != null ? ' (fecha estimada)' : '') + ' · ' + money(result.secondBonus) + ' (solo aguinaldo).'
    : '';
  byId('bonus-next').textContent = bonusText;
  renderPayment();
  renderCalendar();
}

function renderPayment() {
  qSelect.value = stubSelect.value = payment.qna;
  stubSelect.disabled = false;
  previousQna.disabled = payment === schedule[0];
  nextQna.disabled = payment === schedule[schedule.length - 1];
  const next = schedule.find(item => item.date > today());
  const current = closestPayment(schedule, today());
  byId('current-title').textContent = (payment.qna === current.qna && Number(today().slice(0, 4)) === data.year ? 'Tu quincena · ' : 'Quincena consultada · ') + qnaLabel(payment).slice(4);
  byId('payment-date').textContent = dateFor(payment) + (payment.double ? ' · exhibición doble' : estimatedDate(payment.qna) ? '' : ' · pago nominal');
  byId('amount').textContent = payment.active ? money(payment.net) : 'Sin pago modelado';
  byId('gross').textContent = payment.active ? money(payment.gross) : '—';
  byId('deductions').textContent = payment.active ? money(payment.deductions) : '—';
  const nextDate = next?.date ?? (data.nextBonusDate > today() ? data.nextBonusDate : null);
  const nextEstimated = next ? estimatedDate(next.qna) : data.datesConfirmedThroughQna != null;
  byId('next').textContent = nextDate ? (nextEstimated ? 'Próxima fecha estimada · ' : 'Próximo pago en el calendario · ') + showDate(nextDate) : '';
  const notes = [];
  if (payment.lines.some(line => line.evidence === 'estimado')) notes.push('Incluye importes pendientes de cotejar.');
  if (payment.lines.some(line => line.evidence === 'pendiente')) notes.push('El total queda sin las cuotas de compensación de este nombramiento.');
  if (payment.qna === data.bonus.firstQna && payment.active) {
    notes.push('Para el aguinaldo de enero se suponen las mismas horas y derecho en diciembre del año anterior.');
  }
  if (Number(fields.years.value) >= data.seniority.minYears && payment.active) {
    notes.push('La compensación por antigüedad se estima por separado. Falta verificar su efecto en las demás prestaciones.');
  }
  if (fields.bonus.value === '1' && payment.active) {
    notes.push('La opción de agosto solo ajusta el aguinaldo. Revisa la vigencia de tu contrato y el derecho a prima vacacional.');
  }
  byId('payment-note').textContent = notes.join(' ');
  byId('stub-caption').textContent = qnaLabel(payment) + ' · ' + data.categories[fields.category.value].name + ' · ' + fields.hours.value + ' h · ' + dateFor(payment);
  renderLines();
}

const appointments = {
  profA: 'PROFESOR DE ASIGNATURA A',
  profB: 'PROFESOR DE ASIGNATURA B',
  ayudA: 'AYUDANTE DE PROFESOR DE ASIGNATURA A',
  ayudB: 'AYUDANTE DE PROFESOR DE ASIGNATURA B'
};

const receiptNames = {
  'DÍAS DE AJUSTE': 'DIAS DE AJUSTE',
  'DESPENSA EXTRAORDINARIA': 'AYUDA DESPENSA EXTRAORDINARIA',
  'AYUDA PARA ADQUISICIÓN DE LIBROS': 'AYUDA PARA ADQUISICION DE LIBROS',
  'VALE DEL DÍA DEL MAESTRO': 'AYUDA PARA LIBROS, DIA DEL MAESTRO',
  'DIFERENCIA DE APOYO PARA LA SUPERACIÓN': 'DIFERENCIA APOYO PARA LA SUPERACION',
  'DIFERENCIA DE RECONOCIMIENTO': 'DIFERENCIA RECONOCIMIENTO',
  'DIFERENCIA CUOTAS DE COMPENSACIÓN': 'DIFERENCIA CUOTAS DE COMPENSACION',
  'AJUSTE DE VALE DE DESPENSA': 'DESCUENTO VALE DESPENSA',
  'AJUSTE DE VALE DEL DÍA DEL MAESTRO': 'DESCUENTO POR VALE DEL DIA DEL MAESTRO'
};

const insuranceNames = new Map([
  ['SEGURO DE RETIRO, CESANTÍA Y VEJEZ', 'SEG RETIRO, CESANTIA EDAD AVANZADA Y VEJEZ'],
  ['SEGURO DE INVALIDEZ Y VIDA', 'SEGURO DE INVALIDEZ'],
  ['SEGURO DE SALUD (PENSIONADOS)', 'SEGURO DE SALUD PENSIONADOS'],
  ['SEGURO DE SALUD (ACTIVOS)', 'SEGURO DE SALUD PERSONAL ACTIVO'],
  ['SERVICIOS SOCIALES Y CULTURALES', 'SERVICIOS SOCIALES Y CULTURALES']
]);

const meanings = {
  talon: 'He cotejado este concepto con talones reales de la categoría indicada. Los ajustes personales pueden variar.',
  fuente: 'La regla o la cuota proviene del CCT, del tabulador o de la ley. Falta cotejar su aplicación a este caso.',
  estimado: 'El cálculo usa una proyección o un prorrateo que falta confirmar con un talón de esta categoría.',
  pendiente: 'Falta información para determinar la cantidad. El importe queda fuera del total.'
};

function badge(status) {
  const button = element('button', evidenceLabels[status], 'evidence ' + status);
  button.type = 'button';
  button.dataset.status = status;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'pagos-tooltip');
  return button;
}

const tooltip = byId('tooltip');
let popup;
function closePopup() {
  if (!popup) return;
  popup.box.hidden = true;
  popup.trigger.setAttribute('aria-expanded', 'false');
  popup.trigger.removeAttribute('aria-describedby');
  popup = undefined;
}

function placePopup() {
  if (!popup) return;
  const { box, trigger } = popup;
  const anchor = trigger.getBoundingClientRect();
  const top = (document.querySelector('.site-header')?.getBoundingClientRect().bottom || 0) + 8;
  const spaceBelow = window.innerHeight - anchor.bottom - 18;
  const spaceAbove = anchor.top - top - 8;
  box.style.maxHeight = Math.max(90, Math.max(spaceAbove, spaceBelow)) + 'px';
  const left = Math.min(anchor.left, document.documentElement.clientWidth - box.offsetWidth - 12);
  box.style.left = Math.max(12, left) + 'px';
  const above = spaceAbove > spaceBelow && spaceBelow < box.scrollHeight;
  box.style.top = (above ? anchor.top - box.offsetHeight - 7 : anchor.bottom + 7) + 'px';
}

function openPopup(trigger, pinned) {
  closePopup();
  const box = document.getElementById(trigger.getAttribute('aria-controls'));
  if (box === tooltip) {
    const status = trigger.dataset.status;
    const provisional = data?.provisionalFromQna != null;
    if (provisional && status === 'talon') {
      box.textContent = 'La verificación corresponde a talones del cierre de ' + (data.year - 1) + '. Falta cotejar los depósitos de ' + data.year + '.';
    } else if (provisional && status === 'estimado' && payment?.qna >= data.provisionalFromQna) {
      box.textContent = 'Proyección con las tarifas de cierre de ' + (data.year - 1) + ', pendiente de la revisión salarial y contractual.';
    } else box.textContent = meanings[status];
  }
  box.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-describedby', box.id);
  popup = { trigger, box, pinned };
  placePopup();
}

document.addEventListener('click', event => {
  const trigger = event.target.closest('#pagos .pagos-field-help, #talon [data-status]');
  if (trigger) {
    if (popup?.trigger === trigger && popup.pinned) closePopup();
    else openPopup(trigger, true);
  } else if (!popup?.box.contains(event.target)) closePopup();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closePopup();
});
document.addEventListener('focusin', event => {
  if (popup && popup.trigger !== event.target && !popup.box.contains(event.target)) closePopup();
});
const stub = document.getElementById('talon');
stub.addEventListener('pointerover', event => {
  const button = event.target.closest('[data-status]');
  if (event.pointerType === 'mouse' && button && !popup?.pinned) openPopup(button, false);
});
stub.addEventListener('pointerout', event => {
  if (!popup || popup.pinned || popup.box !== tooltip) return;
  if (popup.trigger.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return;
  closePopup();
});
stub.addEventListener('toggle', () => { if (!stub.open) closePopup(); });
window.addEventListener('resize', placePopup);
window.addEventListener('scroll', () => {
  if (!popup) return;
  const rect = popup.trigger.getBoundingClientRect();
  if (rect.bottom < 0 || rect.top > window.innerHeight) closePopup();
  else placePopup();
}, { passive: true });

for (const status of Object.keys(meanings)) byId('legend').append(badge(status));

function receiptGroup(table, title, rows) {
  if (!rows.length) return;
  const body = table.createTBody();
  const heading = element('th', title, 'receipt-group');
  heading.scope = 'rowgroup';
  heading.colSpan = 2;
  body.insertRow().append(heading);
  for (const line of rows) {
    const row = body.insertRow();
    const name = element('th');
    name.scope = 'row';
    const label = line.label === 'SUELDOS' ? appointments[fields.category.value] : receiptNames[line.label] || line.label;
    const link = element('a', label);
    link.href = '#guia-' + line.id;
    name.append(link);
    if (line.evidence) name.append(badge(line.evidence));
    const amount = element('td', line.display || money(Math.abs(line.amount)), 'receipt-amount');
    if (line.id === 'isr') row.className = 'receipt-isr';
    if (line.kind === 'note') row.className = 'receipt-note';
    row.append(name, amount);
  }
}

function receiptColumn(title, totalLabel, amount, groups) {
  const panel = element('div', undefined, 'receipt-panel');
  const table = element('table', undefined, 'receipt-table');
  const header = table.createTHead().insertRow();
  for (const text of [title, 'IMPORTE']) {
    const th = element('th', text);
    th.scope = 'col';
    header.append(th);
  }
  for (const [name, lines] of groups) receiptGroup(table, name, lines);
  const total = element('div', undefined, 'receipt-total');
  total.append(element('span', totalLabel), element('strong', money(amount)));
  panel.append(table, total);
  return panel;
}

function renderLines() {
  closePopup();
  const list = byId('lines');
  list.replaceChildren();
  if (!payment.active) {
    list.append(element('p', 'Con cero horas no hay movimientos para esta quincena.'));
    return;
  }
  const income = payment.lines.filter(line => line.kind === 'income');
  const deductions = payment.lines.filter(line => line.kind === 'deduction');
  const ordered = (lines, ids) => ids.flatMap(id => lines.filter(line => line.id === id));
  const other = ordered(income, ['cuotas']);
  for (const note of payment.lines.filter(line => line.kind === 'note' && line.id !== 'descanso')) {
    other.push({ ...note, display: 'Sin incluir' });
  }
  const left = receiptColumn('PERCEPCIONES', 'TOTAL PERCEPCIONES', payment.gross, [
    ['SUELDOS', ordered(income, ['sueldo', 'antiguedad', 'complemento'])],
    ['PRESTACIONES', ordered(income, ['material', 'ajuste', 'prima', 'aguinaldo', 'despensa', 'libros', 'maestro'])],
    ['ESTIMULOS POR EVALUACION Y DESEMPEÑO', ordered(income, ['superacion', 'reconocimiento'])],
    ['PERCEPCIONES POR UNICA VEZ Y OTROS PAGOS', other]
  ]);
  const social = [{ id: 'isr', label: 'IMPUESTO PERSONAL (ISR)', display: 'Variable (no modelado)' }];
  for (const prefix of ['', 'DIFERENCIA · ']) {
    for (const [key, name] of insuranceNames) {
      const line = deductions.find(line => line.id === 'issste' && line.label === prefix + key);
      if (line) social.push({ ...line, label: prefix + name });
    }
  }
  const right = receiptColumn('DESCUENTOS', 'TOTAL DESCUENTOS (modelados)', payment.deductions, [
    ['RETENCIONES Y CUOTAS DE SEGURIDAD SOCIAL', social],
    ['DESCUENTOS', ordered(deductions, ['seguro', 'despensa', 'maestro'])]
  ]);
  const frame = element('div', undefined, 'receipt-frame');
  frame.append(left, right);
  const net = element('div', undefined, 'receipt-net');
  net.append(element('span', 'NETO ESTIMADO (antes de ISR)'), element('strong', money(payment.net)));
  list.append(frame, net);
  const extra = holidayAmounts.get(payment.qna);
  if (extra) {
    const day = data.holidays.find(day => day.qna === payment.qna);
    const note = element('aside', undefined, 'receipt-holiday');
    const heading = element('div', undefined, 'holiday-heading');
    const link = element('a', 'Cláusula 60 · ' + day.name);
    link.href = '#guia-descanso';
    const status = Number(fields.years.value) >= data.seniority.minYears ? 'estimado' : extra.evidence;
    heading.append(link, badge(status));
    const detail = element('div', undefined, 'holiday-detail');
    detail.append(
      element('span', 'No incluida en la suma · +' + money(extra.amount) + ' si aplica'),
      element('span', 'Percepciones con Cl. 60: ' + money(payment.gross + extra.amount)),
      element('span', 'Neto antes de ISR: ' + money(payment.net + extra.amount))
    );
    note.append(heading, detail);
    list.append(note);
  }
}

function reveal(id) {
  const target = document.getElementById(id);
  if (!target || !target.closest('#pagos')) return;
  closePopup();
  if (target.matches('#guia details')) document.getElementById('guia').open = true;
  if (target.tagName === 'DETAILS') {
    target.open = true;
    target.querySelector('summary').focus({ preventScroll: true });
  }
  target.scrollIntoView({ block: 'start' });
}

function navigate(id) {
  if (location.hash !== '#' + id) {
    try { history.pushState(null, '', '#' + id); }
    catch { location.hash = id; }
  }
  reveal(id);
}

document.getElementById('pagos').addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.hash.slice(1));
});
window.addEventListener('hashchange', () => reveal(location.hash.slice(1)));

function renderCalendar() {
  const target = byId('calendar');
  target.replaceChildren();
  const table = element('table', undefined, 'pagos-calendar-table');
  table.append(element('caption', 'Calendario anual de pagos de ' + data.year, 'pagos-sr-only'));
  const header = table.createTHead().insertRow();
  for (const label of ['Quincena', data.datesConfirmedThroughQna != null ? 'Fecha de pago' : 'Fecha nominal', 'Percepciones', 'Deducciones del modelo', 'Estimado antes de ISR']) {
    const th = element('th', label);
    th.scope = 'col';
    header.append(th);
  }
  let previousMonth;
  let body;
  for (const item of schedule) {
    const month = item.date.slice(0, 7);
    if (month !== previousMonth) {
      body = table.createTBody();
      const monthRow = body.insertRow();
      monthRow.className = 'pagos-month';
      const monthHeader = element('th', monthFormat.format(new Date(item.date + 'T00:00:00Z')));
      monthHeader.scope = 'rowgroup';
      monthHeader.colSpan = 5;
      monthRow.append(monthHeader);
      previousMonth = month;
    }
    const row = body.insertRow();
    if (item.qna === payment.qna) row.className = 'is-current';
    const th = element('th');
    th.scope = 'row';
    const button = element('button', qnaLabel(item), 'pagos-q-button');
    button.type = 'button';
    if (item.qna === payment.qna) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => {
      selectPayment(item);
      navigate('talon');
    });
    th.append(button);
    row.append(th, element('td', dateFor(item)));
    for (const [label, value] of [['Percepciones', item.gross], ['Deducciones', item.deductions], ['Antes de ISR', item.net]]) {
      const td = element('td', undefined, 'pagos-number');
      td.append(element('span', label, 'pagos-mobile-label'), document.createTextNode(item.active ? money(value) : '—'));
      row.append(td);
    }
  }
  const footer = table.createTFoot().insertRow();
  const heading = element('th', 'Total anual');
  heading.scope = 'row';
  heading.colSpan = 2;
  footer.append(heading);
  for (const [key, label] of [['gross', 'Percepciones'], ['deductions', 'Deducciones del modelo'], ['net', 'Estimado antes de ISR']]) {
    const cents = schedule.reduce((total, item) => total + item[key], 0);
    const cell = element('td', undefined, 'pagos-number');
    cell.append(element('span', label, 'pagos-mobile-label'), document.createTextNode(money(cents)));
    footer.append(cell);
  }
  target.append(table);
}

form.addEventListener('submit', event => event.preventDefault());
form.addEventListener('input', event => {
  if ([fields.year, fields.remember].includes(event.target)) return;
  byId('share-status').replaceChildren();
  update();
  if (form.checkValidity()) persist();
});
fields.year.addEventListener('change', () => { loadYear(fields.category.value); persist(); });
fields.remember.addEventListener('change', () => {
  if (fields.remember.checked) persist();
  else { try { localStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ } }
});
function selectPayment(item) {
  if (!item) return;
  selectionIsManual = true;
  byId('share-status').replaceChildren();
  payment = item;
  renderPayment();
  renderCalendar();
}
for (const selector of [qSelect, stubSelect]) {
  selector.addEventListener('change', () => selectPayment(schedule.find(item => item.qna === Number(selector.value))));
}
previousQna.addEventListener('click', () => selectPayment(schedule[schedule.indexOf(payment) - 1]));
nextQna.addEventListener('click', () => selectPayment(schedule[schedule.indexOf(payment) + 1]));
byId('share').addEventListener('click', async () => {
  if (!payment || !form.checkValidity()) return;
  const state = inputs();
  const url = location.protocol === 'file:' ? new URL('https://lorenzoalvarado.github.io/es/pagos/') : new URL(location.pathname, location.origin);
  url.search = new URLSearchParams({
    y: data.year, cat: state.category, h: state.firstHours,
    ant: state.years, agu: state.bonus, q: payment.qna
  });
  const target = byId('share-status');
  try {
    await navigator.clipboard.writeText(url.href);
    target.textContent = 'Enlace copiado con año, quincena, nombramiento, horas, antigüedad y opción de aguinaldo.';
  } catch {
    const link = element('a', 'Abrir enlace de este ejemplo');
    link.href = url.href;
    target.replaceChildren(link);
  }
});
const category = restore();
fields.year.replaceChildren(...years.map(year => option(year, year)));
const preferredYear = [query.get('y'), String(saved.year), today().slice(0, 4)].find(year => years.includes(year));
fields.year.value = preferredYear ?? years[0];
if (years.length) loadYear(category);
else { clearDynamic(); showNotice('El calendario de pagos todavía no está disponible.'); }
