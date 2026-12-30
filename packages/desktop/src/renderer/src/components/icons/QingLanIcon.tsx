/** QingLanPierce brand mark: a compact Q formed by a prompt bracket. */
export function QingLanIcon({ size = 18, className }: { size?: number; className?: string }) {
	return (
		<svg
			className={className}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="M6.5 4.5H12a6.5 6.5 0 1 1 0 13H8a3.5 3.5 0 0 1-3.5-3.5V7"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path
				d="m14.5 14.5 5 5"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
			/>
			<path
				d="M7.5 9h6.5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				opacity=".55"
			/>
		</svg>
	);
}
