import { requireAddress } from "../builders/create-holding";
import { parseCentrifugeId } from "../builders/manager-call";
import { parseAmount, parseUint128 } from "../builders/money";
import { BuilderArgumentMismatchError } from "../errors";

/**
 * How one argument is written, always as a string so a raw integer survives JSON, and read by the same parsers the
 * builders use, so a proposal stored as valid is never refused when it is built.
 */
export type OperationArgumentKind =
  "amount" | "assetId" | "centrifugeId" | "address";

export interface OperationArgument {
  readonly kind: OperationArgumentKind;
  /** For an `amount`: its decimals, a number or the token whose decimals apply. */
  readonly decimals?: 18 | "asset" | "share";
}

/** The arguments a proposal for an operation carries, keyed by the catalogue id; an operation not listed takes no proposal. */
export const OPERATION_ARGUMENTS = {
  updateSharePrice: {
    pricePerShare: { kind: "amount", decimals: 18 },
  },
  approveDeposits: {
    assetId: { kind: "assetId" },
    amount: { kind: "amount", decimals: "asset" },
  },
  approveRedeems: {
    assetId: { kind: "assetId" },
    amount: { kind: "amount", decimals: "share" },
  },
  issueSharesDirect: {
    centrifugeId: { kind: "centrifugeId" },
    address: { kind: "address" },
    shares: { kind: "amount", decimals: "share" },
  },
} as const satisfies Record<string, Record<string, OperationArgument>>;

export type OperationWithArguments = keyof typeof OPERATION_ARGUMENTS;

const PARSERS: Record<
  OperationArgumentKind,
  (value: string, field: string) => unknown
> = {
  amount: parseAmount,
  assetId: parseUint128,
  centrifugeId: parseCentrifugeId,
  address: requireAddress,
};

function kindError(
  kind: OperationArgumentKind,
  name: string,
  value: unknown,
): string | null {
  if (typeof value !== "string") {
    return `${name} must be a string`;
  }
  try {
    PARSERS[kind](value, name);
    return null;
  } catch (error) {
    if (error instanceof BuilderArgumentMismatchError) {
      return error.message;
    }
    throw error;
  }
}

/** Why `values` name something that is no argument of `operation`, or null when every key is one of its arguments. */
export function unknownArgumentError(
  operation: OperationWithArguments,
  values: Record<string, unknown>,
): string | null {
  const name = Object.keys(values).find(
    (key) =>
      !Object.prototype.hasOwnProperty.call(
        OPERATION_ARGUMENTS[operation],
        key,
      ),
  );
  return name === undefined ? null : `${operation} takes no argument ${name}`;
}

export function hasOperationArguments(
  operation: string,
): operation is OperationWithArguments {
  return Object.prototype.hasOwnProperty.call(OPERATION_ARGUMENTS, operation);
}

/** Why `args` are not the arguments of `operation`, or null when they are: every argument present and well formed, none other. */
export function operationArgumentsError(
  operation: OperationWithArguments,
  args: Record<string, unknown>,
): string | null {
  const unknown = unknownArgumentError(operation, args);
  if (unknown !== null) {
    return unknown;
  }
  for (const [name, argument] of Object.entries(
    OPERATION_ARGUMENTS[operation] as Record<string, OperationArgument>,
  )) {
    const error = kindError(argument.kind, name, args[name]);
    if (error !== null) {
      return error;
    }
  }
  return null;
}
