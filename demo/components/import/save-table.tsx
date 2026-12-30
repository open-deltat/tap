/** A link in the look of the lists around it that hands the browser a .csv file. `table` is written on the click. */
export function SaveTable({ name, says, table }: { name: string; says: string; table: () => Promise<string> }) {
  const save = async () => {
    const url = URL.createObjectURL(new Blob([await table()], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <button type="button" onClick={() => void save()} className="inline-flex min-h-11 items-center self-start text-left text-[14.5px] font-semibold underline underline-offset-4">
      {says}
    </button>
  );
}
