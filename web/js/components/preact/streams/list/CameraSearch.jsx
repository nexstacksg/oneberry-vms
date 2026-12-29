/** Search by name, IP address, RTSP link or tag (never by password) */
export function CameraSearch({ value, onChange, testId }) {
  return (
    <div className="relative w-full lg:max-w-md lg:flex-1" role="search">
      <svg
        className="pointer-events-none absolute z-10 left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        <circle cx="7" cy="7" r="4.5" strokeWidth="1.5" />
        <path
          d="M10.5 10.5L14 14"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <input
        type="search"
        value={value}
        onInput={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onChange("");
          }
        }}
        placeholder="Search name, IP, RTSP link or tag"
        aria-label="Search cameras by name, IP address, RTSP link or tag"
        data-testid={testId}
        autoComplete="off"
        spellCheck={false}
        className="input input-pill streams-search-input w-full"
      />
      {value && (
        <button
          type="button"
          className="absolute z-10 right-1.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Clear search"
          title="Clear search"
          onClick={() => onChange("")}
        >
          <svg
            className="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeWidth="1.6"
              d="M4.5 4.5l7 7M11.5 4.5l-7 7"
            />
          </svg>
        </button>
      )}
    </div>
  );
}
