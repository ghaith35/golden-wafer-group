export function TicketProductName({ name }: { name: string }) {
  return (
    <span
      title={name}
      className="block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-start font-black leading-tight"
    >
      <bdi style={{ fontSize: 12 }}>{name}</bdi>
    </span>
  );
}
