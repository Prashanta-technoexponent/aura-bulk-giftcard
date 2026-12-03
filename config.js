exports.validateToken=(client_id)=>{
    const tokens = {
        "1ccad6eb-4eb7-4f8c-ba60-f85fc3a3fbcb":"a587c79652afdeb7b1b9df3b23d4d257f568f6301c40169cc5c30039259b7e48", //lcb
        "b1ddf8c1-d589-4102-959b-007babd8905c":"811bdff2a497ae40fc0dea9bbb0403b00c4daf146023281501fe65e304dd5ea2", //froth
        "c096ccc9-dfb3-40df-9390-df52a2dfbaca":"8d412365b74357537dbadc71ec2c42cae6e7d46c64db5a87bdbb2970bc5a3f78",//bailey
        "f2cec487-dc6a-497d-af01-99a4e2313ad1":"9f4a2a73b03083179fc6ecefd706ab8fbc356e21dd83b6fec04a98d02e7b929a",//wverley
        "f046be1c-db35-4df1-a9a4-71b830099239":"4e3dac51d0aa5ae45470440773c97bc76a83b01a3c233039f7227f396494db90" //milton
    }
    return tokens[client_id];
}