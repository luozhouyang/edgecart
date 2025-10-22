import { v7 as uuidv7 } from 'uuid';

export const generateId = (prefix: string): string => {
    return `${prefix}-${uuidv7()}`;
}
