function Stars({ value, row, column, path }: CellRenderProps) {
  const runtime = useGridRuntime();
  const setRating = (n: number) =>
    runtime.level(path).writeCell({ rowId: row.id, colId: column.id }, n);
  return [1, 2, 3, 4, 5].map((n) => (
    <span key={n} onClick={() => setRating(n)}>
      {n <= Number(value) ? "★" : "☆"}
    </span>
  ));
}

column({
  id: "rating",
  name: "Rating",
  renderCell: (props) => <Stars {...props} />,
  edit: {
    editor: RatingEditor,
    startsOn: ["enter", "type"],
  },
});
