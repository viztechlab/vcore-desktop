Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.Text = "PilotFixture 0,0"
$form.TopMost = $true
$form.StartPosition = "CenterScreen"
$form.ClientSize = [Drawing.Size]::new(640,380)
$script:a = 0
$script:b = 0
foreach ($i in 0,1) {
    $pane = New-Object System.Windows.Forms.Panel
    $pane.Bounds = [Drawing.Rectangle]::new(($i*320),0,320,380)
    $pane.BackColor = if ($i -eq 0) { [Drawing.Color]::FromArgb(30,70,110) } else { [Drawing.Color]::FromArgb(120,80,40) }
    $pane.AutoScroll = $true
    $pane.AutoScrollMinSize = [Drawing.Size]::new(290,3000)
    $pane.Add_MouseEnter({ $this.Focus() })
    $pane.Add_MouseWheel({
        $pt = $this.Location
        if ($pt.X -lt 320) { $script:a -= $_.Delta } else { $script:b -= $_.Delta }
        $this.AutoScrollPosition = [Drawing.Point]::new(0, $(if ($pt.X -lt 320) { $script:a } else { $script:b }))
        $_.Handled = $true
        $form.Text = "PilotFixture $(-$form.Controls[0].AutoScrollPosition.Y),$(-$form.Controls[1].AutoScrollPosition.Y)"
    })
    $form.Controls.Add($pane)
}
$form.Add_Shown({ $form.BringToFront(); $form.Activate(); $form.Controls[0].Focus() })
[Windows.Forms.Application]::Run($form)
