// test/js/guard/kit/kindTablePin — the pin shape shared by the kind/value table lists.
export type KindTablePin = {
  readonly file: string;
  readonly name: string;
  readonly entries: Readonly<Record<string, string>>;
};
