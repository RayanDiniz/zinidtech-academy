/** Mantém só os dígitos. */
export function normalizeCpf(value: string): string {
  return value.replace(/\D/g, '');
}

/** Valida CPF pelos dois dígitos verificadores. Recusa sequências repetidas (111.111.111-11 etc.). */
export function isValidCpf(value: string): boolean {
  const cpf = normalizeCpf(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digit = (len: number): number => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(cpf[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]);
}

/** Máscara para exibição ao próprio titular: só os dois últimos dígitos aparecem. */
export function maskCpf(cpfDigits: string): string {
  return `***.***.***-${cpfDigits.slice(-2)}`;
}
