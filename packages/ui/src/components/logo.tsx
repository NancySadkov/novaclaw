export const Logo = (props: { class?: string }) => {
  return (
    <svg
      data-component="logo-wordmark"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 720 180"
      fill="none"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <text
        x="360"
        y="90"
        text-anchor="middle"
        dominant-baseline="central"
        textLength="540"
        lengthAdjust="spacing"
        font-family="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
        font-size="104"
        font-weight="800"
        fill="var(--icon-base)"
      >
        NovaClaw
      </text>
    </svg>
  )
}
