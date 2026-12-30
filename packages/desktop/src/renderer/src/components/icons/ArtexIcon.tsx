/** ARTEX multi-platform mark: a target/radar hexagon. */
export function ArtexIcon({ size = 18, className }: { size?: number; className?: string }) {
	return (
		<svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4L12 2.8Z"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinejoin="round"
			/>
			<path
				d="M12 8 15.6 12 12 16 8.4 12 12 8Z"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinejoin="round"
				opacity=".55"
			/>
			<circle cx="12" cy="12" r="1.5" fill="currentColor" />
		</svg>
	);
}
