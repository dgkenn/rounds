// Integer-cent rate math shared by checkout, the Toast simulator and the close-out sheet.
export const centsAtRate = (amount, basisPoints) => Math.floor((amount * basisPoints + 5000) / 10000);
