// A // comment after a one-line macro's value is not part of the value:
// it used to be, and commented out the rest of every line using it.
#ZL 3       //cells per z-level
#P(X) ((X)+1) //plus one
#U "http://x"  //a url: the // in the string stays
#Q (1 + 2) // parens

a = ZL + 1 ;
b = P(2) * ZL ;
c = U ;
d = Q * ZL ;
