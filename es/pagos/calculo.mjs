// Importes en centavos. Las horas se representan en medias horas.
export function rounded(numerator, denominator) {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

const salaryStatus = (category, period) => category.verified ? 'talon' : period === 1 ? 'fuente' : 'estimado';
const observed = category => category.verified ? 'talon' : 'fuente';
const sum = values => values.reduce((total, value) => total + value, 0);

export function adjustmentDays(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 6 : 5;
}

export function makeSchedule(data, inputs) {
  const category = data.categories[inputs.category];
  // Falta cotejar si la antigüedad se integra en la base de estas prestaciones.
  const benefitEvidence = status => inputs.years >= data.seniority.minYears ? 'estimado' : status;
  const units = qna => 2 * (qna < data.hoursSwitchQna ? inputs.firstHours : inputs.secondHours);
  const byHour = (rate, hours, divisor = 1) => rounded(rate * hours, 2 * divisor);
  function periodOf(qna) {
    for (let i = data.periods.length - 1; i >= 0; i--) {
      if (data.periods[i].start <= qna) return i;
    }
    return -1;
  }
  const bonusOf = (monthlyRate, hourUnits, entitlement) =>
    rounded(monthlyRate * hourUnits * data.bonus.halfDays[entitlement], 60);

  const schedule = [];
  for (const [index, date] of data.payments.entries()) {
    if (date === null) continue;
    const qna = index + 1;
    const double = data.payments[index + 1] === null;
    const count = double ? 2 : 1;
    const hours = units(qna);
    const period = periodOf(qna);
    const rate = category.salary[period];
    const preliminary = data.provisionalFromQna != null && qna >= data.provisionalFromQna;
    const statusOf = evidence => preliminary && evidence !== 'pendiente' ? 'estimado' : evidence;
    const tariffStatus = statusOf(salaryStatus(category, period));
    const regular = hours > 0;
    const retro = qna === data.rateChangeQna && units(qna - 1) > 0;
    const basis = byHour(rate, hours, 2);
    const monthlyNumerator = rate * hours;
    const hasEven = double || qna % 2 === 0;
    const carriesJanuaryBonus = qna === data.bonus.firstQna && inputs.priorBonus > 0 && inputs.priorHours > 0;
    const active = regular || carriesJanuaryBonus;
    const updated = period > 0;
    const rule = observed(category);
    const lines = [];
    const add = (id, label, amount, evidence, method, kind = 'income') => {
      if (amount !== 0) lines.push({ id, label, amount, evidence: statusOf(evidence), method, kind });
    };
    const note = (id, label, evidence, method) => lines.push({ id, label, amount: null, evidence: statusOf(evidence), method, kind: 'note' });
    const income = (id, label, n, d, evidence, method) => add(id, label, rounded(n, d), evidence, method);

    if (regular) {
      add('sueldo', 'SUELDOS', basis * count, tariffStatus, 'Tarifa del bloque × horas contratadas ÷ 2 por quincena.');
      if (retro) {
        const unitsBefore = units(qna - 1);
        add('sueldo', 'DIFERENCIA DE SUELDOS', byHour(rate, unitsBefore, 2) - byHour(category.salary[0], unitsBefore, 2), rule, 'Diferencia entre tarifa nueva y anterior aplicada a las horas de QNA 03.');
      }
      const seniority = data.seniority;
      if (inputs.years >= seniority.minYears) {
        const seniorRate = Math.min(inputs.years, seniority.firstTierYears) * seniority.basisPoints[0]
          + Math.max(inputs.years - seniority.firstTierYears, 0) * seniority.basisPoints[1];
        income('antiguedad', 'COMPENSACIÓN POR ANTIGÜEDAD', basis * seniorRate * count, 10000, 'fuente', 'Sueldo base × porcentaje por años cumplidos.');
      }
      if (category.professor && hours >= data.complement.minHours * 2) {
        income('complemento', 'COMPLEMENTO A PROFESORES DE ASIGNATURA', data.complement.rates[Number(updated)] * hours * count, 4, 'estimado', 'Modelo de la guía: cuota × horas ÷ 2. El prorrateo sigue pendiente de cotejo con talón.');
      }
      income('material', 'MATERIAL DIDACTICO', category.material * hours * count, 4, rule, 'Cuota de material didáctico × horas ÷ 2 por quincena.');
      if (hasEven) add('despensa', 'AYUDA DESPENSA', data.pantry.evenNet + data.pantry.deduction, rule, 'Vale ordinario de la quincena par; el ajuste de un centavo figura en deducciones.');
      if (qna === data.pantry.extraQna) add('despensa', 'DESPENSA EXTRAORDINARIA', data.pantry.extra, category.verified ? 'talon' : 'estimado', 'Pago extraordinario observado en diciembre.');
      if (hours <= data.support.maxHours * 2) {
        income('superacion', 'APOYO PARA LA SUPERACION ACADEMICA', data.support.semester[Number(updated)] * count, data.support.installments, rule, 'Cuota semestral ÷ 12 × quincenas de la exhibición; redondeo en el renglón final.');
        if (retro && units(qna - 1) <= data.support.maxHours * 2) {
          income('superacion', 'DIFERENCIA DE APOYO PARA LA SUPERACIÓN', data.support.semester[1] - data.support.semester[0], data.support.installments, rule, 'Diferencia del prorrateo correspondiente a QNA 03.');
        }
      }
      income('reconocimiento', 'RECONOCIMIENTO PERSONAL ACADEMICO ASIGNATURA', category.recognition[Number(updated)] * hours * count, 4, rule, 'Cuota de reconocimiento × horas ÷ 2 por quincena.');
      if (retro) {
        income('reconocimiento', 'DIFERENCIA DE RECONOCIMIENTO', (category.recognition[1] - category.recognition[0]) * units(qna - 1), 4, rule, 'Diferencia de la cuota correspondiente a QNA 03.');
      }
      if (hasEven && category.compensation) {
        income('cuotas', 'CUOTAS DE COMPENSACION AL PERSONAL', category.compensation[Number(updated)] * hours, 2, 'talon', 'Cuota mensual × horas, en quincena par.');
        if (retro) income('cuotas', 'DIFERENCIA CUOTAS DE COMPENSACIÓN', category.compensationRetro * hours, 2, 'talon', 'Ajuste único observado en QNA 04.');
      } else if (hasEven) {
        note('cuotas', 'CUOTAS DE COMPENSACION AL PERSONAL', 'pendiente', 'Importe fuera del total hasta verificar la cuota para este nombramiento.');
      }
      if (qna === data.adjustmentQna) {
        income('ajuste', 'DÍAS DE AJUSTE', monthlyNumerator * adjustmentDays(data.year), 60, benefitEvidence(rule), 'Sueldo mensual de julio × días de ajuste ÷ 30.');
      }
      if (data.vacationQnas.includes(qna)) {
        income('prima', 'PRIMA VACACIONAL', monthlyNumerator * data.vacationDays * data.vacationBasisPoints, 60 * 10000, benefitEvidence(category.verified ? 'talon' : 'estimado'), '60 % de 20 días de sueldo con las horas de julio o diciembre, según la exhibición.');
      }
      if (qna === data.bonus.qna) {
        add('aguinaldo', 'AGUINALDO', bonusOf(rate, hours, inputs.bonus), benefitEvidence(category.verified ? 'talon' : 'estimado'), 'Sueldo de diciembre × días de la exhibición ÷ 30, con las horas vigentes en diciembre.');
      }
      if (qna === data.books.qna) add('libros', 'AYUDA PARA ADQUISICIÓN DE LIBROS', data.books.rates[Number(hours >= 2 * data.books.threshold)], rule, 'Pago único según el tramo de horas.');
      if (qna === data.teacherVoucher.qna) add('maestro', 'VALE DEL DÍA DEL MAESTRO', data.teacherVoucher.net + data.pantry.deduction, rule, 'Vale único; el ajuste de un centavo figura en deducciones.');
    }
    if (carriesJanuaryBonus) {
      add('aguinaldo', 'AGUINALDO', bonusOf(category.salary[0], inputs.priorHours * 2, inputs.priorBonus), benefitEvidence(category.verified ? 'talon' : 'estimado'), 'Segunda exhibición del año anterior con la tarifa y horas de diciembre de ese año.');
    }
    const holiday = regular && data.holidays.find(item => item.qna === qna);
    if (holiday && inputs.holidays) {
      income('descanso', 'DÍAS DE DESCANSO OBLIGATORIO', monthlyNumerator, 60, category.verified ? 'talon' : 'estimado', holiday.name + '. Un día de sueldo del bloque.');
    } else if (holiday) {
      note('descanso', 'DÍAS DE DESCANSO OBLIGATORIO', 'opcional', holiday.name + '. Activa la cláusula 60 si aplica a tu caso.');
    }
    if (regular) {
      for (const [label, rateNumerator] of data.issste) {
        const percentage = rateNumerator * 100 / data.isssteDenominator;
        add('issste', label, -rounded(basis * count * rateNumerator, data.isssteDenominator), observed(category), percentage.toLocaleString('es-MX') + ' % de SUELDOS en esta exhibición. Redondeo individual.', 'deduction');
      }
      if (retro) {
        const difference = lines.find(line => line.label === 'DIFERENCIA DE SUELDOS')?.amount ?? 0;
        for (const [label, rateNumerator] of data.issste) {
          add('issste', 'DIFERENCIA · ' + label, -rounded(difference * rateNumerator, data.isssteDenominator), observed(category), 'Cuota individual sobre la diferencia de sueldos de QNA 03, registrada por separado.', 'deduction');
        }
      }
      add('seguro', 'SEGURO VARIOS ACADEMICO', -data.insurance * count, rule, 'Cuota fija por quincena × número de quincenas.', 'deduction');
      if (hasEven) add('despensa', 'AJUSTE DE VALE DE DESPENSA', -data.pantry.deduction, rule, 'Descuento de un centavo del vale ordinario.', 'deduction');
      if (qna === data.teacherVoucher.qna) add('maestro', 'AJUSTE DE VALE DEL DÍA DEL MAESTRO', -data.pantry.deduction, rule, 'Descuento de un centavo del vale del maestro.', 'deduction');
    }
    const gross = sum(lines.filter(line => line.kind === 'income').map(line => line.amount));
    const deductions = -sum(lines.filter(line => line.kind === 'deduction').map(line => line.amount));
    const extras = (double && regular) || carriesJanuaryBonus || lines.some(line =>
      line.kind === 'income' && (['ajuste', 'prima', 'aguinaldo', 'libros', 'maestro', 'descanso'].includes(line.id) || line.label.startsWith('DIFERENCIA') || line.label === 'DESPENSA EXTRAORDINARIA'));
    schedule.push({ qna, double, date: data.year + '-' + date, lines, gross, deductions, net: gross - deductions, extras, active, tariffStatus });
  }
  const last = schedule.find(payment => payment.qna === data.bonus.qna);
  const secondBonus = last?.lines.find(line => line.id === 'aguinaldo')?.amount ?? 0;
  return { schedule, secondBonus };
}

export function closestPayment(schedule, today) {
  // A deposit on the current date takes precedence over the preceding one.
  const upcoming = schedule.find(item => item.date >= today);
  let latest;
  for (let i = schedule.length - 1; i >= 0; i--) {
    if (schedule[i].date < today) {
      latest = schedule[i];
      break;
    }
  }
  const nominalQna = (Number(today.slice(5, 7)) - 1) * 2 + (Number(today.slice(8)) > 15 ? 2 : 1);
  const current = schedule.find(item => item.qna === nominalQna || (item.double && item.qna + 1 === nominalQna));
  if (upcoming?.date === today) return upcoming;
  return (String(current?.date).slice(0, 4) === today.slice(0, 4) ? current : null) ?? latest ?? upcoming;
}
