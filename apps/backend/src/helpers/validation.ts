export const validateConfigNumber = (
    value: string,
    min = 1,
    max?: number,
): string => {
    if (isNaN(parseInt(value))) {
        return '⚠️ Please provide a valid number.';
    }

    if (parseInt(value) < min) {
        return `⚠️ Value must be greater than or equal to ${min}.`;
    }

    if (max !== undefined && parseInt(value) > max) {
        return `⚠️ Value must be less than or equal to ${max}.`;
    }

    return '';
};
