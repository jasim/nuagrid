const status = select({
  id: "status",
  name: "Status",
  edit: "default",
  options: ["To do", "In progress", "Blocked", "Done"],
  renderCell: ({ value, defaultContent }) => (
    <Pill tone={value}>{defaultContent}</Pill>
  ),
});
