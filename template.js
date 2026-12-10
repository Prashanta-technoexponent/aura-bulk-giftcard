exports.getTemplate=()=>{
    return `
    <html data-abp-filters-channel="54b7a327-0200-446f-a897-ab192da398e3" style="color-scheme: light;">
<head></head>
<body style="background-color: rgb(255, 255, 255); color: rgb(29, 35, 39);" data-new-gr-c-s-check-loaded="14.1166.0"
	data-gr-ext-installed="">
	<table width="100%" id="outer_wrapper" role="presentation" style="background-color: #fff;" bgcolor="#fff">
		<tbody>
			<tr>
				<td></td>
				<td width="600">
					<div id="wrapper" dir="ltr"
						style="margin: 0 auto; padding: 24px 0; width: 100%; max-width: 600px; -webkit-text-size-adjust: none;"
						width="100%">
						<table border="0" cellpadding="0" cellspacing="0" height="100%" width="100%" id="inner_wrapper"
							role="presentation" style="background-color: #fff; border-radius: 8px;" bgcolor="#fff">
							<tbody>
								<tr>
									<td align="center" valign="top">
										<table border="0" cellpadding="0" cellspacing="0" width="100%"
											role="presentation">
											<tbody>
												<tr>
													<td id="template_header_image" style="padding: 32px 32px 0;">
														<p class="email-logo-text" style="color: #111; font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; font-size: 18px; margin-bottom: 0; text-align: left;" align="left"><a href="https://giftcards.auraloyalty.com.au" style="font-weight: normal; color: inherit; text-decoration: none;"></a></p>
													</td>
												</tr>
											</tbody>
										</table>
										<table border="0" cellpadding="0" cellspacing="0" width="100%"
											id="template_container" role="presentation"
											style="box-shadow: none; background-color: #fff; border: 0; border-radius: 3px;"
											bgcolor="#fff">
											<tbody>
												<tr>
													<td align="center" valign="top">
														<table border="0" cellpadding="0" cellspacing="0" width="100%" id="template_header" role="presentation" style="background-color: #fff; color: #111; border-bottom: 0; font-weight: bold; line-height: 100%; vertical-align: middle; font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; border-radius: 3px 3px 0 0;" bgcolor="#fff">
															<tbody>
																<tr>
																	<td id="header_wrapper"
																		style="padding: 20px 32px 0; display: block;">
																		<h1 style="font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; font-size: 32px; font-weight: 700; letter-spacing: -1px; margin: 0; color: #111; background-color: inherit; text-align: left; line-height: 1em;" bgcolor="inherit">Congratulations, you have
																			received an Aura Gift Card
																		</h1>
																	</td>
																</tr>
															</tbody>
														</table>
													</td>
												</tr>
												<tr>
													<td align="center" valign="top">
														<table border="0" cellpadding="0" cellspacing="0" width="100%" id="template_body" role="presentation">
															<tbody>
																<tr>
																	<td valign="top" id="body_content" style="background-color: #fff;" bgcolor="#fff">
																		<table border="0" cellpadding="20" cellspacing="0" width="100%" role="presentation">
																			<tbody>
																				<tr>
																					<td valign="top"
																						id="body_content_inner_cell"
																						style="padding: 20px 32px 32px;">
																						<div id="body_content_inner"
																							style="color: #414141; font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; font-size: 16px; line-height: 150%; text-align: left;"
																							align="left">
																							<div id="giftcard__container"
																								style="margin-bottom: 20px; color: #111;">
																								<div id="giftcard__body"
																									style="margin-bottom: 20px;">
																									<p style="margin: 0 0 16px;">Enjoy your new gift card! Redeemable at any Aura venue.</p>
																								</div>
																								<table id="giftcard__card" style="padding: 20px 20px; text-align: center; background: #f5f5f5; font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; width: 100%;" bgcolor="#f5f5f5" width="100%">
																									<tbody>
																										<tr>
																											<td
																												style="padding: 12px;">

																												<div id="giftcard__card-image"
																													style="margin-bottom: 20px;">
																													<img alt=""
																														src="{{complimentary_logo_url}}"
																														width="100%"
																														height="auto"
																														style="border: none; display: inline-block; font-size: 14px; font-weight: bold; height: auto; outline: none; text-decoration: none; text-transform: capitalize; vertical-align: middle; max-width: 100%; margin-right: 0;"
																														border="0">
																												</div>

																												<div
																													id="giftcard__card-amount-container">
																													<div>
																														Amount:
																													</div>
																													<div id="giftcard__card-amount"
																														style="font-size: 42px; display: block; line-height: 42px; font-weight: bold; color: #111; padding: 3px 0; margin-bottom: 20px;">
																														<span
																															class="woocommerce-Price-amount amount"><span
																																class="woocommerce-Price-currencySymbol"
																																dir="auto">$</span>{{denomination}}</span>
																													</div>
																												</div>

																												<div
																													id="giftcard__card-code-container">
																													<p
																														style="margin: 0 0 16px;">
																														Print
																														this
																														email
																														and
																														bring
																														it
																														to
																														the
																														venue
																														to
																														redeem,
																														or
																														click
																														the link below to add it to your Mobile Wallet.
																													</p>
																													<span
																														id="giftcard__card-code"
																														style="color: #2f2f2f; font-weight: bold; margin-top: 4px; font-size: 14px; line-height: 16px; border: 1px solid #2f2f2f; padding-top: 5px; padding-bottom: 5px; padding-left: 10px; padding-right: 10px; white-space: nowrap;">{{card_id}}</span>
																												</div>

																												<table
																													role="presentation"
																													width="100%"
																													cellspacing="0"
																													cellpadding="0"
																													border="0"
																													style="margin-top: 24px;">
																													<tbody>
																														<tr>
																															<td align="center"
																																bgcolor="#ffffff"
																																style="padding: 16px; background-color: #ffffff;">
																																<img src="data:image/png;base64,{{barcode_base64}}"
																																	alt="Gift card barcode"
																																	width="360"
																																	style="font-size: 14px; font-weight: bold; outline: none; text-decoration: none; text-transform: capitalize; vertical-align: middle; margin-right: 24px; display: block; width: 360px; max-width: 100%; height: auto; margin: 0 auto; border: 0;"
																																	align="center"
																																	border="0">
																															</td>
																														</tr>
																													</tbody>
																												</table>

																												<p style="margin: 16px 0 0; text-align: center;"
																													align="center">
																													<a href="{{wallet_url}}" style="color: #111; font-weight: normal; text-decoration: underline;">Add to your Mobile Wallet</a>
																												</p>

																											</td>
																										</tr>
																									</tbody>
																								</table>

																							</div>
																							<p
																								style="margin: 0 0 16px;text-align: center;">
																								Gift cards redeemable in venue only.</p>
																						</div>
																					</td>
																				</tr>
																			</tbody>
																		</table>

																	</td>
																</tr>
															</tbody>
														</table>

													</td>
												</tr>
											</tbody>
										</table>
									</td>
								</tr>
								<tr>
									<td align="center" valign="top">

										<table border="0" cellpadding="10" cellspacing="0" width="100%"
											id="template_footer" role="presentation">
											<tbody>
												<tr>
													<td valign="top" style="padding: 0; border-radius: 0;">
														<table border="0" cellpadding="10" cellspacing="0" width="100%"
															role="presentation">
															<tbody>
																<tr>
																	<td colspan="2" valign="middle" id="credit"
																		style="border-radius: 0; border: 0; border-top: 1px solid rgba(0,0,0,.2); font-family: &quot;Helvetica Neue&quot;,Helvetica,Roboto,Arial,sans-serif; font-size: 12px; line-height: 140%; text-align: center; padding: 32px; color: #111;"
																		align="center">
																		<p style="margin: 0;">Click link to see <a href="https://auraloyalty.com.au" style="font-weight: normal; text-decoration: underline; color: #111;">Aura venues</a></p>
																	</td>
																</tr>
															</tbody>
														</table>
													</td>
												</tr>
											</tbody>
										</table>

									</td>
								</tr>
							</tbody>
						</table>
					</div>
				</td>
				<td></td>
			</tr>
		</tbody>
	</table>


</body>

</html>
    
    `
}